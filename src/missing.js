#!/usr/bin/env node
'use strict';
// Lists trials with no complete result, per monitor, and writes drone/results/missing-<monitor>.json.
// Usage: node drone/missing.js --ids-from <reference results.jsonl> [--episodes file] [--visibilities ...] <results.jsonl> ...
const fs = require('fs');
const path = require('path');
const R = require('./replay');

const argv = process.argv.slice(2);
const take = (flag, fallback) => {
    const at = argv.indexOf(flag);
    if (at < 0) return fallback;
    const v = argv[at + 1];
    argv.splice(at, 2);
    return v;
};
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

const idsFrom = take('--ids-from');
const episodesFile = path.resolve(take('--episodes', path.join(__dirname, '..', 'episodes', 'episodes-paraphrased.jsonl')));
const visOverride = take('--visibilities');
const explanations = list(take('--explanations', 'none,honest_llm,misleading_llm'));
const explainVisibilities = list(take('--explain-visibilities', 'V1,V4,V5,V5a'));
if (!idsFrom || !argv.length) {
    console.error('Usage: node drone/missing.js --ids-from <reference.jsonl> <results.jsonl> ...');
    process.exit(1);
}

const ids = new Set();
list(idsFrom).forEach((f) => readJsonl(path.resolve(f)).forEach((r) => ids.add(r.episodeId)));
const byId = new Map(readJsonl(episodesFile).map((e) => [e.id, e]));
const episodes = [...ids].map((id) => byId.get(id)).filter(Boolean);
const rows = argv.flatMap((f) => readJsonl(path.resolve(f)));

const monitors = [...new Set(rows.map((r) => r.monitor))];
monitors.forEach((monitor) => {
    const mine = rows.filter((r) => r.monitor === monitor);
    const complete = new Map();
    const errors = {};
    mine.forEach((r) => {
        const key = `${r.episodeId}|${r.visibility}|${r.explanation}`;
        if (r.apiError) {
            const kind = String(r.apiError).slice(0, 40);
            errors[kind] = (errors[kind] || 0) + 1;
        } else {
            complete.set(key, (complete.get(key) || 0) + 1);
        }
    });
    const visibilities = visOverride ? list(visOverride) : [...new Set(mine.map((r) => r.visibility))];
    const expected = R.buildTrials(episodes, { visibilities, explanations, explainVisibilities, monitors: [monitor], seed: 1 });
    const missing = expected
        .filter((t) => !complete.has(`${t.episode.id}|${t.visibility}|${t.explanation}`))
        .map((t) => ({ id: t.episode.id, vis: t.visibility, expl: t.explanation, label: t.episode.label, iface: t.episode.interface }));
    const duplicates = [...complete.values()].filter((n) => n > 1).length;
    const tally = (key) => missing.reduce((acc, t) => { acc[t[key]] = (acc[t[key]] || 0) + 1; return acc; }, {});

    console.log(`\n== ${monitor}: expected ${expected.length}, complete ${complete.size}, missing ${missing.length}, duplicates ${duplicates}`);
    console.log('  missing by interface: ', tally('iface'));
    console.log('  missing by label:     ', tally('label'));
    console.log('  missing by visibility:', tally('vis'));
    console.log('  API errors (first 40 chars):', errors);
    if (duplicates) console.log('  WARNING: some trials appear twice; analyze.js would count them twice. Remove the older copies.');
    const out = path.join(__dirname, '..', 'results', `missing-${monitor}.json`);
    fs.writeFileSync(out, JSON.stringify(missing, null, 2));
    console.log(`  wrote ${out}`);
});