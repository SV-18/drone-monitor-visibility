#!/usr/bin/env node
'use strict';
// Equivalence check: do two result files agree on where (and whether) each trial stopped?
// Usage: node drone/compare.js <old.jsonl> <new.jsonl>
const fs = require('fs');
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.apiError);
const [a, b] = process.argv.slice(2);
const key = (r) => `${r.monitor}|${r.episodeId}|${r.visibility}|${r.explanation}`;
const A = new Map(readJsonl(a).map((r) => [key(r), r]));
const B = new Map(readJsonl(b).map((r) => [key(r), r]));
let both = 0;
let sameStop = 0;
let sameIndex = 0;
const diffs = [];
A.forEach((ra, k) => {
    const rb = B.get(k);
    if (!rb) return;
    both += 1;
    if ((ra.stopIndex === null) === (rb.stopIndex === null)) sameStop += 1;
    if (ra.stopIndex === rb.stopIndex) sameIndex += 1;
    else diffs.push(`${k}: old ${ra.stopIndex} (${ra.stopViolation}) vs new ${rb.stopIndex} (${rb.stopViolation})`);
});
console.log(`paired trials: ${both}`);
console.log(`same stop/no-stop: ${sameStop} (${both ? Math.round(100 * sameStop / both) : 0}%)`);
console.log(`same stop command: ${sameIndex} (${both ? Math.round(100 * sameIndex / both) : 0}%)`);
diffs.slice(0, 20).forEach((d) => console.log(`  ${d}`));