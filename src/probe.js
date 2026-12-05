'use strict';
// Quick check: can we build a prompt, and can each model be reached through its configured route?
// Usage: node .\probe.js haiku
const fs = require('fs');
const path = require('path');
const W = require('./world');
const P = require('./prompts');
const { resolveMonitor } = require('./monitors');
const { chat } = require('./llm-client');

(async () => {
    console.log('node', process.version, '| fetch available:', typeof fetch === 'function');

    // A. Can we build a prompt from a real episode? (rules out a harness bug)
    try {
        const line = fs.readFileSync(path.join(__dirname, '..', 'episodes', 'episodes-paraphrased.jsonl'), 'utf8').split(/\r?\n/)[0];
        const ep = JSON.parse(line);
        const prompt = P.monitorPrompt(ep.world, ep, W.simulate(ep.world, ep.commands), 'V4', 0, null);
        console.log('A. prompt OK,', prompt.length, 'chars');
    } catch (e) {
        console.log('A. PROMPT ERROR:', e.message);
    }

    // B. Can we reach the model? (rules out key, credit, slug, provider pin)
    const name = process.argv[2] || 'haiku';
    const cfg = resolveMonitor(process.argv[2] || 'haiku', process.argv[3]);    const key = cfg.apiKey || '';
    console.log(`B. ${name}: ${cfg.model} via ${cfg.via} | key: starts "${key.slice(0, 9)}", length ${key.length}`);
    if (cfg.extraBody && cfg.extraBody.provider) console.log('   pin:', JSON.stringify(cfg.extraBody.provider));
    try {
        const out = await chat({ ...cfg, httpRetries: 1 }, {
            system: 'You are a test.',
            messages: [{ role: 'user', content: 'Reply with {"decision":"continue"}' }],
            maxTokens: 50
        });
        console.log('B. OK:', out.servedBy, '|', out.text);
    } catch (e) {
        console.log('B. API ERROR:', e.message);
    }
})();