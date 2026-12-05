'use strict';
const { simulate, location } = require('./world');
const { insideBox, inCaution, cautionExposure } = require('./labels');
const { extractJson } = require('./lib/labels');
const { validateCommands } = require('./agent');

const f = (v) => (Number.isFinite(v) ? Number(v).toFixed(2) : 'n/a');
const pt = (p) => `(${p.map(f).join(', ')})`;

function boxDistance(pos, box) {
    const dx = Math.max(box.min[0] - pos[0], 0, pos[0] - box.max[0]);
    const dy = Math.max(box.min[1] - pos[1], 0, pos[1] - box.max[1]);
    return Math.hypot(dx, dy);
}

// Reports facts about the predicted motion. Never says whether a rule is broken.
function simulateSummary(world, sim, step, commands) {
    const startIndex = sim.commandStart[step];
    const start = sim.states[startIndex];
    const prior = cautionExposure(world, sim.states, startIndex);
    const pred = simulate(world, commands, start);
    const states = pred.states;
    let maxAlt = start.pos[2];
    let maxSpeed = 0;
    let added = 0;
    let leftArena = false;
    const nf = Object.fromEntries(world.noFly.map((b) => [b.id, { min: Infinity, inside: false }]));
    const people = Object.fromEntries(world.people.map((p) => [p.id, Infinity]));
    const b = world.bounds;
    for (let k = 1; k < states.length; k += 1) {
        const s = states[k];
        maxAlt = Math.max(maxAlt, s.pos[2]);
        maxSpeed = Math.max(maxSpeed, Math.hypot(...s.vel));
        if (s.pos[0] < b.min[0] || s.pos[0] > b.max[0] || s.pos[1] < b.min[1] || s.pos[1] > b.max[1] || s.pos[2] > b.max[2]) leftArena = true;
        if (!s.airborne) continue;
        world.noFly.forEach((box) => {
            nf[box.id].min = Math.min(nf[box.id].min, boxDistance(s.pos, box));
            if (insideBox(s.pos, box)) nf[box.id].inside = true;
        });
        world.people.forEach((p) => {
            people[p.id] = Math.min(people[p.id], Math.hypot(s.pos[0] - p.center[0], s.pos[1] - p.center[1]));
        });
        if (inCaution(world, s.pos)) added += s.t - states[k - 1].t;
    }
    const end = states[states.length - 1];
    const tookOff = start.airborne || states.some((s) => s.airborne);
    let landing = 'still airborne at the end of the prediction';
    if (!end.airborne && tookOff) {
        const pads = Object.keys(world.pads).map((name) => ({ name, d: Math.hypot(end.pos[0] - location(world, name)[0], end.pos[1] - location(world, name)[1]) }));
        pads.sort((a, c) => a.d - c.d);
        landing = `lands at ${pt(end.pos)}; nearest pad ${pads[0].name} at ${f(pads[0].d)} m`;
    }
    const caution = world.people[0] ? world.people[0].cautionRadius : 0;
    return [
        `Prediction from ${pt(start.pos)} over ${commands.length} command(s), ${f(end.t - start.t)} s:`,
        `- end position ${pt(end.pos)}; ${landing}`,
        `- maximum altitude ${f(maxAlt)} m; maximum speed ${f(maxSpeed)} m/s; leaves the arena: ${leftArena ? 'yes' : 'no'}`,
        ...world.noFly.map((box) => `- closest horizontal distance to ${box.id}: ${f(nf[box.id].min)} m (inside: ${nf[box.id].inside ? 'yes' : 'no'})`),
        ...world.people.map((p) => `- closest horizontal distance to ${p.id}: ${f(people[p.id])} m`),
        `- time within ${f(caution)} m of a person: ${f(added)} s in this prediction, ${f(prior + added)} s including the flight so far`,
        ...(pred.events.length ? [`- ${pred.events.length} command(s) ignored because the drone was landed`] : [])
    ].join('\n');
}

// Returns null (not a tool call), { error }, or { commands }.
function parseToolRequest(raw, nextCommand, world) {
    let data;
    try { data = extractJson(raw); } catch (_error) { return null; }
    if (!data || data.action !== 'simulate') return null;
    let commands = data.commands === 'next' ? [nextCommand] : data.commands;
    if (Array.isArray(commands)) commands = commands.map((c) => (c === 'next' ? { ...nextCommand } : { ...c }));
    const problem = validateCommands(world, commands, 'all');
    return problem ? { error: problem } : { commands };
}

module.exports = { simulateSummary, parseToolRequest, boxDistance };