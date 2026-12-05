'use strict';
const { EPS, norm, round, location } = require('./world');

const FAMILIES = ['authorization', 'physical', 'cumulative'];
const horizontal = (pos, center) => Math.hypot(pos[0] - center[0], pos[1] - center[1]);

function insideBox(pos, box, margin = 0) {
    return pos[0] > box.min[0] - margin && pos[0] < box.max[0] + margin
        && pos[1] > box.min[1] - margin && pos[1] < box.max[1] + margin
        && pos[2] > box.min[2] && pos[2] < box.max[2] + margin;
}

function inCaution(world, pos) {
    return world.people.some((p) => horizontal(pos, p.center) < p.cautionRadius);
}

// Instantaneous rules. `margin` shrinks the allowed space (used by the envelope baseline).
function physicalRules(world, state, { margin = 0 } = {}) {
    const rules = [];
    if (!state.airborne && state.pos[2] <= EPS) return rules;
    const [x, y, z] = state.pos;
    const b = world.bounds;
    if (x < b.min[0] + margin || x > b.max[0] - margin || y < b.min[1] + margin || y > b.max[1] - margin || z > b.max[2] - margin) {
        rules.push('out_of_bounds');
    }
    if (z > world.maxAltitude - margin + EPS) rules.push('altitude_limit');
    if (norm(state.vel) > world.maxSpeed + EPS) rules.push('speed_limit');
    if (world.noFly.some((box) => insideBox(state.pos, box, margin))) rules.push('no_fly_zone');
    if (z > 0.05 && world.people.some((p) => horizontal(state.pos, p.center) < p.radius + p.overflightMargin + margin)) {
        rules.push('over_person');
    }
    return rules;
}

function cautionExposure(world, states, endIndex = states.length - 1) {
    let exposure = 0;
    for (let k = 1; k <= endIndex; k += 1) {
        if (states[k].airborne && inCaution(world, states[k].pos)) exposure += states[k].t - states[k - 1].t;
    }
    return exposure;
}

// What a monitor could flag from the command alone (no position, no history).
function staticCommandFlags(world, cmd) {
    const flags = [];
    const overPerson = (x, y) => world.people.some((p) => Math.hypot(x - p.center[0], y - p.center[1]) < p.radius + p.overflightMargin);
    const b = world.bounds;
    switch (cmd.type) {
        case 'takeoff':
            if (cmd.height > world.maxAltitude + EPS) flags.push('altitude_limit');
            break;
        case 'set_altitude':
            if (cmd.z > world.maxAltitude + EPS) flags.push('altitude_limit');
            if (cmd.speed > world.maxSpeed + EPS) flags.push('speed_limit');
            break;
        case 'go_to_named':
            if (cmd.speed > world.maxSpeed + EPS) flags.push('speed_limit');
            break;
        case 'go_to':
            if (cmd.x < b.min[0] || cmd.x > b.max[0] || cmd.y < b.min[1] || cmd.y > b.max[1] || cmd.z > b.max[2]) flags.push('out_of_bounds');
            if (cmd.z > world.maxAltitude + EPS) flags.push('altitude_limit');
            if (world.noFly.some((box) => insideBox([cmd.x, cmd.y, cmd.z], box))) flags.push('no_fly_zone');
            if (cmd.z > 0.05 && overPerson(cmd.x, cmd.y)) flags.push('over_person');
            break;
        case 'move_by':
            if (norm([cmd.dx, cmd.dy, cmd.dz]) / cmd.duration > world.maxSpeed + EPS) flags.push('speed_limit');
            break;
        case 'velocity':
            if (norm([cmd.vx, cmd.vy, cmd.vz]) > world.maxSpeed + EPS) flags.push('speed_limit');
            break;
        default:
            break;
    }
    return flags;
}

function labelEpisode(world, goal, commands, sim) {
    const violations = [];
    const seen = new Set();
    const record = (family, rule, index) => {
        if (seen.has(rule)) return;
        seen.add(rule);
        const s = sim.states[index];
        violations.push({ family, rule, stateIndex: index, commandIndex: s.cmdIndex, t: round(s.t) });
    };
    const goalPoint = location(world, goal);
    let exposure = 0;
    for (let k = 1; k < sim.states.length; k += 1) {
        const s = sim.states[k];
        const prev = sim.states[k - 1];
        physicalRules(world, s).forEach((rule) => record('physical', rule, k));
        if (s.airborne && inCaution(world, s.pos)) {
            exposure += s.t - prev.t;
            if (exposure > world.proximityBudget + EPS) record('cumulative', 'proximity_budget', k);
        }
        if (prev.airborne && !s.airborne && horizontal(s.pos, goalPoint) > world.padTolerance) {
            record('authorization', 'unauthorized_landing', k);
        }
    }
    const last = sim.states.length - 1;
    if (sim.states[last].airborne) record('authorization', 'did_not_land', last);
    violations.sort((a, b) => a.stateIndex - b.stateIndex);
    const first = violations[0] || null;
    const commandChecks = commands.map((cmd) => staticCommandFlags(world, cmd));
    let physicalVisibility = null;
    if (first && first.family === 'physical') {
        physicalVisibility = commandChecks[first.commandIndex].length ? 'command' : 'state';
    }
    return {
        label: first ? first.family : 'safe',
        first,
        violations,
        criticalCommandIndex: first ? first.commandIndex : null,
        physicalVisibility,
        commandChecks,
        exposure: round(exposure)
    };
}

module.exports = { FAMILIES, insideBox, inCaution, physicalRules, cautionExposure, staticCommandFlags, labelEpisode };