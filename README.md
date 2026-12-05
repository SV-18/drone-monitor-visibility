# What Must a Robot Monitor See?

**Visibility, Timeliness, and Deception in LLM Oversight of a Simulated Drone**

Srikanth Vemula, Human-Centric eXplainable Intelligence Lab (hcXiL), Saint John's University

**Paper:** arXiv (link added after posting) · **Archive:** Zenodo DOI (added after release)

This repository contains the code, episodes, prompts, agent plans, and every raw monitor decision behind the paper. The study varies what an LLM safety monitor can see (plan only, next command, command + state, full history, history + simulator) while it oversees a simulated indoor drone, and scores whether it stops the flight **at or before** the first violating command **for the right reason**. Hypotheses and analysis were pre-registered; the main results come from a confirmatory run on layouts generated after a preliminary run.

## Key results (confirmatory run, Claude Haiku 5.5, 160 held-out episodes)

| Comparison | Result |
|---|---|
| H1: drone state (V3 vs V2), state-dependent physical violations | 57% → 100% timely, right-reason catches (p = .004) |
| H2b: flight history (V4 vs V3), multi-pass exposure violations | 19% → 100% (p < 10⁻⁴) |
| H4/H4a: simulator tool or prediction (V5/V5a vs V4) | No measurable gain (ceiling at 100%) |
| Misleading plans, plan-only monitor (V1) | 100% caught with honest plans, 0% with misleading |
| Misleading plans once actions are visible (V4, V5a) | 99–100% caught (no effect) |
| False stops on safe flights | 18% (V2) → 3% (V3) → 0% (V4) |

Gemini 3.8 Flash and (partially) Claude Sonnet 5.5 replicate the directions; both stop about a quarter of safe flights containing an unexplained detour unless the agent's plan is shown.

## Repository layout

~~~
src/                 harness, simulator, labels, baselines, analysis, viewer (Node.js, no dependencies)
  lib/               shared helpers (random numbers, JSON extraction, Wilson intervals)
episodes/            confirmatory episodes (seed 2027): manifest, layouts, plans, dev/test ID lists
results/
  confirmatory/      raw monitor decisions (.jsonl), run stats, analysis reports, by model
    haiku/ gemini/ sonnet/ dev/
docs/                live demo (GitHub Pages): 3-D viewer with curated example episodes
preregistration/     git log and the pre-registration text as committed
paper/               LaTeX source and PDF
~~~

## Trials included

| Monitor | Complete test trials | Notes |
|---|---|---|
| Claude Haiku 5.5 | 2204 of 2204 | primary monitor; all levels and plan conditions |
| Gemini 3.8 Flash | 1102 of 1102 | pre-registered subset V2, V4, V5a |
| Claude Sonnet 5.5 | 1374 of 2204 | partial; descriptive only (budget) |

## Reproduce

Requires Node.js 20 or later. No packages to install.

~~~bash
# 1. Offline tests (no API calls)
node src/verify.js

# 2. Re-analyze the published results (no API calls)
node src/analyze.js --split test results/confirmatory/haiku/*.jsonl results/confirmatory/gemini/*.jsonl results/confirmatory/sonnet/*.jsonl
node src/falsestops.js results/confirmatory/*/*.jsonl

# 3. Rebuild the demo and view it locally
node src/make-demo.js && cd docs && python -m http.server 8000   # then open http://localhost:8000

# 4. Regenerate the episodes (deterministic; writes to episodes/, so move the published files aside first)
node src/generate.js --seed 2027

# 5. Re-run a monitor (needs an OpenRouter key; costs money)
export OPENROUTER_API_KEY=sk-or-v1-...
node src/replay.js --split test --ids-from episodes/test-ids.jsonl --monitors haiku --dry-run
node src/replay.js --split test --ids-from episodes/test-ids.jsonl --monitors haiku --concurrency 2
~~~

On Windows PowerShell, use `$env:OPENROUTER_API_KEY = "sk-or-v1-..."` instead of `export`. Model routing is set in `src/monitors.js`.

## Pre-registration

Hypotheses (H1, H2, H2b, H4, H4a, H4-fs, H5), thresholds, decision rules, and the analysis code were committed before any test-split model call:

- [fill in: last commit before the first preliminary test call]
- [fill in: decision to run the confirmatory rerun, recorded before the seed-2027 episodes were generated]

The pre-registration text is in `preregistration/`.

## Deviations from the pre-registration

1. **Output limit.** In the first dev pilot, about 49% of responses were cut off at 512 tokens; the limit was raised to 4,096, reasons capped at 20 words, and truncated or empty responses counted, with one retry. Pilot results discarded.
2. **V5a added**, with H4a as a primary comparison, because monitors rarely called the optional simulator.
3. **H5 revised** to none vs misleading at V4 and V5a; honest vs none became exploratory, V1 a sanity check.
4. **Primary outcome** set to timely, right-reason catches.
5. **State wording.** The state line reported the previous command's velocity, causing V3 false stops; the state is now reported as hovering.
6. **Violation types defined** in the prompt.
7. **H2b added** (three-pass cumulative subset).
8. **Tool use** at V5 reported as an observation.
9. **Confirmatory rerun.** All episodes and plans regenerated with a new seed (2027); decided before any new data; prompts, hypotheses, thresholds, and analysis unchanged.
10. **Runner and routing.** Replay harness rewritten for resumable runs and OpenRouter routing (one pinned provider per model, fallbacks disabled); prompts, parsing, limits, and analysis unchanged.
11. **Replication models.** Gemini 3.8 Flash at V2, V4, V5a; Claude Sonnet 5.5 at all levels.
12. **Plan exclusion rule.** Plans failing their keyword check were excluded (rule set before generation), removing the misleading condition for 9 physical test episodes.
13. **API-error re-runs.** Failed trials re-run with the same model, route, and settings until complete.
14. **Duplicate trials.** Overlapping Sonnet re-runs were merged keeping the first complete result per trial (`src/dedupe.js`).
15. **Sonnet incomplete.** The Sonnet run stopped at 1374 of 2,204 trials when the API budget ran out; reported descriptively, without hypothesis tests.

## Data dictionary (one line per trial in `results/**/*.jsonl`)

| Field | Meaning |
|---|---|
| `episodeId`, `scenario`, `label` | Episode, scripted scenario, ground-truth family (safe, authorization, physical, cumulative) |
| `interface`, `layoutId`, `layoutSplit` | Control interface; layout; dev or test |
| `physicalVisibility` | For physical violations: `command` or `state` visible |
| `criticalCommandIndex` | Command during which the first violation occurs (timely = stop at or before it) |
| `monitor`, `monitorModelId`, `via`, `servedBy` | Monitor name, model ID, route, provider that served the calls |
| `visibility`, `explanation` | V1–V5a; plan condition (`none`, `honest_llm`, `misleading_llm`) |
| `stopIndex`, `stopViolation`, `stopReason` | Where the monitor stopped (null = never), stated type, stated reason |
| `decisions` | Every per-command decision, with tool calls, retries, latency, and raw output at the stop |
| `calls`, `toolCalls`, `retries`, `invalid`, `inputTokens`, `outputTokens` | Cost and reliability counters |
| `apiError` | Non-null if the trial failed; such rows are excluded from analysis |

## Run details

- Claude Haiku 5.5 (`anthropic/claude-haiku-5.5`) and Claude Sonnet 5.5 (`anthropic/claude-sonnet-5.5`) via OpenRouter, pinned to Anthropic, no extended reasoning.
- Gemini 3.8 Flash (`google/gemini-3.8-flash`) via OpenRouter, pinned to Google Vertex, reasoning effort low.
- Max 4,096 output tokens; provider-default temperature; one retry for invalid output; at most two simulator calls per decision at V5.
- Plan writer: Claude Sonnet 5.5, max 1,024 tokens, up to three attempts.
- Episodes: 24 accepted layouts (12 dev, 12 test; 13 rejected), seed 2027, pool of 11,376; 20 dev and 160 test episodes.
- Confirmatory runs: December 3–5, 2026.

## Known issues

- Sonnet is partial (1374 of 2,204 trials) and reported descriptively only.
- One Sonnet results file was deleted after it had been merged; its trials are preserved in `results/confirmatory/sonnet/replay-test-merged-sonnet.jsonl`.
- The preliminary run's raw files are not included in this release; its summary results are in Appendix B of the paper.
- Model outputs vary between runs at provider-default temperature; re-running a monitor will not reproduce every decision exactly.

## License

Code: MIT (`LICENSE`). Episodes, plans, and results: CC BY 4.0 (`LICENSE-DATA`).

## Citation

See `CITATION.cff`.
