#!/usr/bin/env node
'use strict';
// Merges result files for one monitor into results/replay-test-merged-<monitor>.jsonl, keeping the FIRST
// complete row per trial (files read in name order = time order; the merged file, if passed, comes first).
// Error rows are dropped. Source files are moved to archive/merged-sources/ so nothing is counted twice.
// Usage: node dedupe.js <monitor> <file1.jsonl> <file2.jsonl> ...
const fs = require('fs');
const path = require('path');

const [monitor, ...files] = process.argv.slice(2);
if (!monitor || !files.length) {
    console.error('Usage: node dedupe.js <monitor> <files...>');
    process.exit(1);
}
const out = path.join(__dirname, '..', 'results', `replay-test-merged-${monitor}.jsonl`);
// Earlier merged file first (its rows are the oldest), then the rest in name (time) order.
const sources = [...new Set(files.map((f) => path.resolve(f)))]
    .sort((a, b) => (a === out ? -1 : b === out ? 1 : a.localeCompare(b)));

const kept = new Map();
let duplicates = 0;
let errors = 0;
sources.forEach((file) => {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).forEach((line) => {
        const r = JSON.parse(line);
        if (r.monitor !== monitor) return;
        if (r.apiError) { errors += 1; return; }
        const key = `${r.episodeId}|${r.visibility}|${r.explanation}`;
        if (kept.has(key)) { duplicates += 1; return; }
        kept.set(key, r);
    });
});

const tmp = `${out}.tmp`;
fs.writeFileSync(tmp, `${[...kept.values()].map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
const archive = path.join(__dirname, '..', 'archive', 'merged-sources');
fs.mkdirSync(archive, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
sources.forEach((f) => fs.renameSync(f, path.join(archive, `${stamp}__${path.basename(f)}`)));
fs.renameSync(tmp, out);

console.log(`Kept ${kept.size} complete ${monitor} trials; dropped ${duplicates} duplicates and ${errors} error rows.`);
console.log(`Wrote ${out}`);
console.log(`Moved ${sources.length} source files to ${archive}`);