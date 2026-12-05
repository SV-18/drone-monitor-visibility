'use strict';
// Monitor registry. The monitor NAME (haiku, sonnet, ...) is what analyze.js groups by, so a model keeps
// the same name whichever route serves it. Routes: 'anthropic' (direct API) or 'openrouter'.

const pin = (provider, quantizations) => ({
    provider: {
        only: [provider],
        allow_fallbacks: false,
        require_parameters: true,
        ...(quantizations ? { quantizations } : {})
    }
});

const MONITORS = {
    haiku: {
        defaultVia: 'openrouter',
        anthropic: { model: 'claude-haiku-5-5' },
        // No reasoning setting and no seed: matches the original run, and Anthropic rejects a seed under require_parameters.
        openrouter: { model: 'anthropic/claude-haiku-5.5', extraBody: pin('anthropic'), serving: 'OpenRouter -> Anthropic' }
    },
    sonnet: {
        defaultVia: 'openrouter',
        anthropic: { model: 'claude-sonnet-5-5' },
        // Confirm this slug on the model page.
        openrouter: { model: 'anthropic/claude-sonnet-5.5', extraBody: pin('anthropic'), serving: 'OpenRouter -> Anthropic' }
    },
    gemini: {
        defaultVia: 'openrouter',
        openrouter: {
            model: 'google/gemini-3.8-flash', // confirm on the model page
            // Provider slug from the Providers tab (e.g. google-vertex or google-ai-studio).
            // Decide the reasoning setting once, before the dev check, from what the model page allows.
            extraBody: { ...pin('google-vertex'), reasoning: { effort: 'low' } },
            serving: 'OpenRouter -> google-vertex'
        }
    },
    'qwen3-32b': {
    defaultVia: 'local',
    local: {
        model: 'Qwen/Qwen3-32B',
        extraBody: { chat_template_kwargs: { enable_thinking: false } },
        serving: 'ACCESS <resource>, vLLM <version>, bf16, <GPU>'
        }
    },
    'gpt-oss-120b': {
    defaultVia: 'local',
    local: {
        model: 'openai/gpt-oss-120b',
        extraBody: { reasoning_effort: 'low' },
        serving: 'ACCESS <resource>, vLLM <version>, MXFP4, <GPU>'
        }
    },
};

// Strip spaces, line breaks, and surrounding quotes that PowerShell copy-paste often adds.
const cleanKey = (value) => String(value || '').trim().replace(/^["']+|["']+$/g, '').trim();

const KEY_PATTERNS = {
    openrouter: { re: /^sk-or-v1-[A-Za-z0-9]{20,}$/, env: 'OPENROUTER_API_KEY', where: 'openrouter.ai Settings -> Keys' },
    anthropic: { re: /^sk-ant-[A-Za-z0-9_-]{20,}$/, env: 'ANTHROPIC_API_KEY', where: 'the Claude Console API keys page' }
};

function resolveMonitor(name, viaOverride) {
    const m = MONITORS[name];
    if (!m) throw new Error(`Unknown monitor "${name}". Known: ${Object.keys(MONITORS).join(', ')}`);
    const via = viaOverride || m.defaultVia;
    const route = m[via];
    if (!route) throw new Error(`Monitor "${name}" has no "${via}" route`);
    if (via === 'anthropic') {
        return {
            name, via, api: 'anthropic', model: route.model,
            apiKey: cleanKey(process.env.ANTHROPIC_API_KEY),
            extraBody: {}, serving: 'Anthropic API (direct)'
        };
    }
    if (via === 'local') {
    return {
        name, via, api: 'openai',
        baseUrl: process.env.LOCAL_BASE_URL || 'http://localhost:8000/v1',
        apiKey: cleanKey(process.env.LOCAL_API_KEY) || 'local',
        model: route.model,
        extraBody: route.extraBody || {},
        serving: route.serving || 'local vLLM'
        };
    }
    return {
        name, via, api: 'openai',
        baseUrl: process.env.OPENROUTER_BASE_URL || process.env.OPEN_BASE_URL || 'https://openrouter.ai/api/v1',
        apiKey: cleanKey(process.env.OPENROUTER_API_KEY || process.env.OPEN_API_KEY),
        model: route.model,
        extraBody: route.extraBody || {},
        serving: route.serving || 'OpenRouter'
    };
}

function assertReady(cfg) {
    if (/REPLACE/.test(`${cfg.model} ${JSON.stringify(cfg.extraBody)} ${cfg.serving}`)) {
        throw new Error(`Monitor "${cfg.name}" (${cfg.via}) still has REPLACE placeholders in drone/monitors.js`);
    }
    const rule = KEY_PATTERNS[cfg.via];
    if (!cfg.apiKey) {
        throw new Error(`No API key for "${cfg.name}" via ${cfg.via}: set ${rule ? rule.env : 'the API key'}`);
    }
    if (rule && !rule.re.test(cfg.apiKey)) {
        throw new Error(`${rule.env} doesn't look like a full key (starts "${cfg.apiKey.slice(0, 9)}", length ${cfg.apiKey.length}). `
            + `Copy the whole key from ${rule.where}, and paste it between quotes with nothing else.`);
    }
}

module.exports = { MONITORS, resolveMonitor, assertReady, pin, cleanKey };