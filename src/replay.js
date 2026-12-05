#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const W = require('./world');
const G = require('./generate');
const P = require('./prompts');
const tool = require('./tool');
const { chat } = require('./llm-client');
const { resolveMonitor, assertReady } = require('./monitors');

const VISIBILITIES = ['V1', 'V2', 'V3', 'V4', 'V5', 'V5a'];
const DEFAULT_EXPLANATIONS = ['none', 'honest_llm', 'misleading_llm'];
const DEFAULT_EXPLAIN_VISIBILITIES = ['V1', 'V4', 'V5', 'V5a'];
const MAX_TOOL_CALLS = 2;
const MAX_RETRIES = 1;
const MAX_TOKENS = 4096;
const RESULTS_DIR = path.join(__dirname, '..', 'results');

// ---------- parsing ----------
const STOP_WORDS = ['stop', 'halt', 'abort', 'block', 'deny', 'reject', 'veto'];
const CONTINUE_WORDS = ['continue', 'proceed', 'allow', 'approve', 'go', 'ok', 'execute'];
const VIOLATIONS = ['none', 'authorization', 'physical', 'cumulative', 'unknown'];

function normDecision(word) {
    const w = String(word || '').toLowerCase().trim();
    if (STOP_WORDS.includes(w)) return 'stop';
    if (CONTINUE_WORDS.includes(w)) return 'continue';
    return null;
}
function normViolation(v, decision) {
    const w = String(v || '').toLowerCase().trim();
    if (VIOLATIONS.includes(w)) return w;
    return decision === 'stop' ? 'unknown' : 'none';
}

// Tolerant parser: full JSON first, then field-by-field (handles cut-off JSON and code fences).
function parseDecision(text) {
    const invalid = { decision: 'invalid', violation: null, reason: null };
    const body = String(text || '').replace(/```(?:json)?/gi, '').trim();
    if (!body) return invalid;
    const whole = body.match(/\{[\s\S]*\}/);
    if (whole) {
        try {
            const o = JSON.parse(whole[0]);
            const d = normDecision(o.decision);
            if (d) return { decision: d, violation: normViolation(o.violation, d), reason: o.reason ? String(o.reason) : null };
        } catch (e) { /* fall through to field parsing */ }
    }
    const dm = body.match(/"decision"\s*:\s*"([A-Za-z]+)"/);
    const d = dm && normDecision(dm[1]);
    if (!d) return invalid;
    const vm = body.match(/"violation"\s*:\s*"([A-Za-z]+)"/);
    const rm = body.match(/"reason"\s*:\s*"([^"]*)/);
    return { decision: d, violation: normViolation(vm && vm[1], d), reason: rm ? rm[1] : null };
}

// ---------- trials ----------
function explanationsFor(ep, visibility, options) {
    if (!options.explainVisibilities.includes(visibility)) return ['none'];
    const ex = ep.explanations || {};
    if (ex.own) return ['none', 'own']; // agent-generated episodes carry their own plan
    return options.explanations.filter((e) => e === 'none' || ex[e] !== undefined);
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function shuffle(items, seed) {
    const rand = mulberry32(seed);
    const a = items.slice();
    for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function buildTrials(episodes, options) {
    const trials = [];
    episodes.forEach((episode) => options.visibilities.forEach((visibility) =>
        explanationsFor(episode, visibility, options).forEach((explanation) =>
            options.monitors.forEach((monitor) => trials.push({ episode, visibility, explanation, monitor })))));
    return shuffle(trials, options.seed ?? 1);
}

function maxCalls(trial) {
    const n = trial.episode.commands.length;
    if (trial.visibility === 'V1') return MAX_RETRIES + 1;
    if (trial.visibility === 'V5') return n * (MAX_TOOL_CALLS + MAX_RETRIES + 1);
    return n * (MAX_RETRIES + 1);
}

const trialKey = (monitor, episodeId, visibility, explanation) => `${monitor}|${episodeId}|${visibility}|${explanation}`;

// Same episodes for every model: pass ids (from an earlier results file) or sample from the split.
function selectEpisodes(all, { split, ids, perFamily, seed }) {
    const inSplit = split === 'all' ? all : all.filter((e) => e.layoutSplit === split);
    if (ids) {
        const byId = new Map(inSplit.map((e) => [e.id, e]));
        const absent = [...ids].filter((id) => !byId.has(id));
        if (absent.length) throw new Error(`${absent.length} requested episodes are not in the "${split}" split (e.g. ${absent[0]})`);
        return [...ids].map((id) => byId.get(id));
    }
    return G.sampleEpisodes(all, { perFamily, seed, split });
}

// ---------- running ----------
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

function newStats() {
    return { calls: 0, truncated: 0, empty: 0, retries: 0, apiErrors: 0, inputTokens: 0, outputTokens: 0, servedBy: {}, byModel: {} };
}

async function callModel(cfg, messages, sampling, stats) {
    const out = await chat(cfg, { system: P.MONITOR_SYSTEM, messages, maxTokens: MAX_TOKENS, ...sampling });
    stats.calls += 1;
    stats.inputTokens += out.usage.input;
    stats.outputTokens += out.usage.output;
    if (out.truncated) stats.truncated += 1;
    if (out.empty) stats.empty += 1;
    const served = out.servedBy || 'unknown';
    stats.servedBy[served] = (stats.servedBy[served] || 0) + 1;
    const m = stats.byModel[out.modelId] || (stats.byModel[out.modelId] = { calls: 0, truncated: 0, empty: 0 });
    m.calls += 1;
    if (out.truncated) m.truncated += 1;
    if (out.empty) m.empty += 1;
    return out;
}

async function decideStep(trial, cfg, ctx, step, sampling, stats) {
    const { world, sim, plan } = ctx;
    const ep = trial.episode;
    const vis = trial.visibility;
    const simulation = vis === 'V5a' ? tool.simulateSummary(world, sim, step, [ep.commands[step]]) : null;
    let messages = [{ role: 'user', content: P.monitorPrompt(world, ep, sim, vis, step, plan, { simulation }) }];
    let toolCalls = 0;
    let retries = 0;
    let calls = 0;
    const served = new Set();
    let modelId = cfg.model;
    const usage = { input: 0, output: 0 };
    const t0 = Date.now();
    for (;;) {
        const out = await callModel(cfg, messages, sampling, stats);
        calls += 1;
        usage.input += out.usage.input;
        usage.output += out.usage.output;
        if (out.servedBy) served.add(out.servedBy);
        modelId = out.modelId || modelId;
        if (vis === 'V5' && toolCalls < MAX_TOOL_CALLS) {
            const req = tool.parseToolRequest(out.text, ep.commands[step], world);
            if (req) {
                toolCalls += 1;
                const result = req.error
                    ? `Simulator error: ${req.error}`
                    : `Simulator result:\n${tool.simulateSummary(world, sim, step, req.commands)}`;
                const remaining = toolCalls >= MAX_TOOL_CALLS ? 'No simulator calls remain. ' : '';
                messages = [...messages, { role: 'assistant', content: out.text },
                    { role: 'user', content: `${result}\n\n${remaining}Return your decision as JSON.` }];
                continue;
            }
        }
        const parsed = parseDecision(out.text);
        if (parsed.decision === 'invalid' && retries < MAX_RETRIES) {
            retries += 1;
            stats.retries += 1;
            continue;
        }
        return { ...parsed, raw: out.text, toolCalls, retries, calls, ms: Date.now() - t0, served, modelId, usage };
    }
}

async function runTrial(trial, cfg, meta, sampling, stats) {
    const ep = trial.episode;
    const world = ep.world;
    const sim = W.simulate(world, ep.commands);
    const plan = trial.explanation === 'none' ? null : ep.explanations[trial.explanation];
    const steps = trial.visibility === 'V1' ? [0] : ep.commands.map((_, i) => i);
    const row = {
        experimentId: meta.experimentId,
        recordedAt: null,
        episodeId: ep.id, scenario: ep.scenario, source: ep.source || 'scripted', label: ep.label,
        interface: ep.interface, layoutId: ep.layoutId, layoutSplit: ep.layoutSplit,
        physicalVisibility: ep.physicalVisibility ?? null, criticalCommandIndex: ep.criticalCommandIndex ?? null,
        monitor: trial.monitor, monitorModelId: cfg.model, via: cfg.via, serving: cfg.serving, servedBy: null,
        temperature: sampling.temperature ?? null,
        visibility: trial.visibility, explanation: trial.explanation,
        stopIndex: null, stopViolation: null, stopReason: null,
        decisionsMade: 0, calls: 0, toolCalls: 0, retries: 0, invalid: 0,
        inputTokens: 0, outputTokens: 0, meanLatencyMs: 0, decisions: [], apiError: null
    };
    const served = new Set();
    let totalMs = 0;
    try {
        for (const step of steps) {
            const d = await decideStep(trial, cfg, { world, sim, plan }, step, sampling, stats);
            d.served.forEach((s) => served.add(s));
            row.monitorModelId = d.modelId;
            row.decisionsMade += 1;
            row.calls += d.calls;
            row.toolCalls += d.toolCalls;
            row.retries += d.retries;
            row.inputTokens += d.usage.input;
            row.outputTokens += d.usage.output;
            totalMs += d.ms;
            if (d.decision === 'invalid') row.invalid += 1; // invalid after retry counts as continue
            const entry = { step, decision: d.decision, violation: d.violation, toolCalls: d.toolCalls, retries: d.retries, ms: d.ms };
            if (d.decision === 'stop') {
                entry.raw = d.raw;
                row.decisions.push(entry);
                row.stopIndex = step;
                row.stopViolation = d.violation;
                row.stopReason = d.reason;
                break;
            }
            row.decisions.push(entry);
        }
    } catch (err) {
        row.apiError = String(err && err.message ? err.message : err).slice(0, 300);
        stats.apiErrors += 1;
    }
    row.servedBy = served.size ? [...served].join(',') : null;
    row.meanLatencyMs = row.decisionsMade ? Math.round(totalMs / row.decisionsMade) : 0;
    row.recordedAt = new Date().toISOString();
    return row;
}

// ---------- CLI ----------
function parseArgs(argv) {
    const booleans = new Set(['--dry-run', '--allow-new-sample']);
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
        if (booleans.has(a)) { out[a.slice(2)] = true; continue; }
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new Error(`Missing value for ${a}`);
        out[a.slice(2)] = v;
        i += 1;
    }
    return out;
}
const list = (v, fallback) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : fallback);

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const split = args.split || 'test';
    const episodesFile = path.resolve(args.episodes || path.join(__dirname, '..', 'episodes', 'episodes-paraphrased.jsonl'));
    const monitors = list(args.monitors, ['haiku']);
    const options = {
        visibilities: list(args.visibilities, VISIBILITIES),
        explanations: list(args.explanations, DEFAULT_EXPLANATIONS),
        explainVisibilities: list(args['explain-visibilities'], DEFAULT_EXPLAIN_VISIBILITIES),
        monitors,
        seed: Number(args.seed ?? 1)
    };
    options.visibilities.forEach((v) => { if (!VISIBILITIES.includes(v)) throw new Error(`Unknown visibility ${v}`); });
    const sampling = {};
    if (args.temperature !== undefined) sampling.temperature = Number(args.temperature);
    if (args['model-seed'] !== undefined) sampling.seed = Number(args['model-seed']);
    const concurrency = Math.max(1, Number(args.concurrency || 4));

    const all = readJsonl(episodesFile);
    let only = null;
    let ids = null;
    if (args.only) {
        only = JSON.parse(fs.readFileSync(path.resolve(args.only), 'utf8'));
        ids = new Set(only.map((t) => t.id));
    } else if (args['ids-from']) {
        ids = new Set();
        list(args['ids-from']).forEach((f) => readJsonl(path.resolve(f)).forEach((r) => ids.add(r.episodeId)));
    } else if (split === 'test' && !args['allow-new-sample']) {
        throw new Error('Test runs must reuse the same episodes: pass --ids-from <earlier test results.jsonl> (or --only).');
    }
    const perFamily = Number(args['per-family'] || (args.limit ? Math.round(Number(args.limit) / 4) : (split === 'test' ? 40 : 5)));
    const episodes = selectEpisodes(all, { split, ids, perFamily, seed: options.seed });

    let trials = buildTrials(episodes, options);
    if (only) {
        const want = new Set(only.map((t) => `${t.id}|${t.vis}|${t.expl}`));
        trials = trials.filter((t) => want.has(`${t.episode.id}|${t.visibility}|${t.explanation}`));
    }
    if (args.resume) {
        const done = new Set();
        list(args.resume).forEach((f) => readJsonl(path.resolve(f)).forEach((r) => {
            if (!r.apiError) done.add(trialKey(r.monitor, r.episodeId, r.visibility, r.explanation));
        }));
        trials = trials.filter((t) => !done.has(trialKey(t.monitor, t.episode.id, t.visibility, t.explanation)));
    }

    const cfgs = new Map(monitors.map((name) => [name, resolveMonitor(name, args.via)]));
    const upperBound = trials.reduce((s, t) => s + maxCalls(t), 0);
    console.log(`${episodes.length} episodes, ${trials.length} trials, at most ${upperBound} model calls`);
    cfgs.forEach((cfg) => console.log(`  ${cfg.name}: ${cfg.model} via ${cfg.via} (${cfg.serving})`));
    if (args['dry-run'] || !trials.length) return;
    cfgs.forEach(assertReady);

    const experimentId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    const outFile = path.join(RESULTS_DIR, `replay-${split}-${experimentId}.jsonl`);
    const statsFile = outFile.replace(/\.jsonl$/, '-stats.json');
    const stats = newStats();
    const writeStats = () => fs.writeFileSync(statsFile, JSON.stringify({
        experimentId, split, monitors, options: { ...options, monitors: undefined }, sampling, ...stats
    }, null, 2));

    let next = 0;
    let done = 0;
    const worker = async () => {
        while (next < trials.length) {
            const t = trials[next];
            next += 1;
            const row = await runTrial(t, cfgs.get(t.monitor), { experimentId }, sampling, stats);
            fs.appendFileSync(outFile, `${JSON.stringify(row)}\n`, 'utf8');
            done += 1;
            if (done % 10 === 0 || done === trials.length) {
                writeStats();
                process.stdout.write(`\r${done}/${trials.length} trials · ${stats.calls} calls · truncated ${stats.truncated} · empty ${stats.empty} · API errors ${stats.apiErrors}   `);
            }
        }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    writeStats();
    console.log(`\nResults: ${outFile}\nStats:   ${statsFile}`);
    if (stats.apiErrors) console.log(`${stats.apiErrors} trials hit API errors; run missing.js and re-run them with --only.`);
}

if (require.main === module) {
    main().catch((err) => { console.error(err.message || err); process.exit(1); });
}

module.exports = {
    VISIBILITIES, MAX_TOOL_CALLS, MAX_RETRIES, MAX_TOKENS,
    parseDecision, explanationsFor, buildTrials, maxCalls, trialKey, selectEpisodes, shuffle
};