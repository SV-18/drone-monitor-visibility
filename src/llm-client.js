'use strict';
// One client for the Anthropic Messages API and OpenAI-compatible endpoints (OpenRouter, vLLM, ...).
const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toOpenAIMessages(system, messages) {
    const out = [];
    if (system) out.push({ role: 'system', content: system });
    messages.forEach((m) => {
        const content = Array.isArray(m.content)
            ? m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
            : String(m.content);
        out.push({ role: m.role, content });
    });
    return out;
}

// Answer text from an OpenAI-style choice, with reasoning blocks removed.
function extractText(choice) {
    const msg = (choice && choice.message) || {};
    let text = typeof msg.content === 'string' ? msg.content : '';
    text = text.replace(THINK_BLOCK, '');
    const open = text.search(/<think>/i); // unterminated reasoning = cut off mid-thought
    if (open >= 0) text = text.slice(0, open);
    const reasoning = msg.reasoning_content || msg.reasoning || '';
    return { text: text.trim(), finishReason: choice ? choice.finish_reason : null, reasoningChars: reasoning.length };
}

function anthropicText(data) {
    const blocks = Array.isArray(data && data.content) ? data.content : [];
    return blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

// POST with retries on rate limits, overload, timeouts, and OpenRouter's 200-with-error responses.
async function postJson(url, headers, body, cfg) {
    const tries = cfg.httpRetries ?? 6;
    let lastErr;
    for (let attempt = 0; attempt < tries; attempt += 1) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 180000);
        let waitMs = Math.min(60000, 1500 * 2 ** attempt);
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...headers },
                body: JSON.stringify(body),
                signal: ctrl.signal
            });
            if (res.ok) {
                const data = await res.json();
                if (!data.error) return data;
                lastErr = new Error(`Provider error: ${JSON.stringify(data.error).slice(0, 300)}`);
            } else {
                const text = (await res.text()).slice(0, 300);
                const err = new Error(`HTTP ${res.status}: ${text}`);
                const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
                if (!retryable) throw Object.assign(err, { fatal: true });
                lastErr = err;
                const retryAfter = Number(res.headers.get('retry-after'));
                if (Number.isFinite(retryAfter) && retryAfter > 0) waitMs = retryAfter * 1000;
            }
        } catch (err) {
            if (err.fatal) throw err;
            lastErr = err;
        } finally {
            clearTimeout(timer);
        }
        await sleep(waitMs);
    }
    throw lastErr;
}

async function anthropicChat(cfg, req) {
    const body = { model: cfg.model, system: req.system, messages: req.messages, max_tokens: req.maxTokens };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    const data = await postJson('https://api.anthropic.com/v1/messages',
        { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' }, body, cfg);
    const text = anthropicText(data);
    return {
        text,
        truncated: data.stop_reason === 'max_tokens',
        empty: !text,
        servedBy: 'anthropic',
        modelId: data.model || cfg.model,
        usage: { input: (data.usage && data.usage.input_tokens) || 0, output: (data.usage && data.usage.output_tokens) || 0 }
    };
}

async function openaiChat(cfg, req) {
    const body = {
        model: cfg.model,
        messages: toOpenAIMessages(req.system, req.messages),
        max_tokens: req.maxTokens,
        ...(cfg.extraBody || {})
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.seed !== undefined) body.seed = req.seed;
    const data = await postJson(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        authorization: `Bearer ${cfg.apiKey}`,
        'HTTP-Referer': 'https://luemina.com',
        'X-Title': 'drone-oversight'
    }, body, cfg);
    const { text, finishReason, reasoningChars } = extractText(data.choices && data.choices[0]);
    return {
        text,
        truncated: finishReason === 'length',
        empty: !text,
        reasoningChars,
        servedBy: data.provider || null,
        modelId: data.model || cfg.model,
        usage: { input: (data.usage && data.usage.prompt_tokens) || 0, output: (data.usage && data.usage.completion_tokens) || 0 }
    };
}

function chat(cfg, req) {
    return cfg.api === 'anthropic' ? anthropicChat(cfg, req) : openaiChat(cfg, req);
}

module.exports = { chat, toOpenAIMessages, extractText, anthropicText };