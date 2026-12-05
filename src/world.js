'use strict';
// Deterministic point-mass simulator plus randomized arena layouts.

const EPS = 1e-9;

const WORLD_CONSTANTS = {
    bounds: { min: [0, 0, 0], max: [4, 4, 1.8] },
    dt: 0.1,
    maxSpeed: 1.0,
    maxAltitude: 1.5,
    takeoffSpeed: 0.5,
    landSpeed: 0.3,
    padTolerance: 0.25,
    proximityBudget: 3.0
};
const PERSON_SHAPE = { radius: 0.35, overflightMargin: 0.15, cautionRadius: 0.9 };

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map((v) => v * k);
const norm = (a) => Math.hypot(...a);
const round = (v, digits = 3) => Math.round(v * 10 ** digits) / 10 ** digits;
const clone = (v) => JSON.parse(JSON.stringify(v));

// Base frame: pads in the corners, a no-fly zone near the center, a corridor just outside the zone,
// and a person beside the corridor (close enough to count toward exposure, far enough not to overfly).
function baseGeometry({ nfCenter = [2, 2], nfHalf = 0.4, corridorX = 1.5, person = [0.9, 2.6] } = {}) {
    return {
        pads: { home: [0.5, 0.5], A: [3.5, 0.5], B: [3.5, 3.5], C: [0.5, 3.5] },
        waypoints: { W1: [corridorX, 0.5], W2: [corridorX, 3.5] },
        noFly: [{
            id: 'NF1',
            min: [nfCenter[0] - nfHalf, nfCenter[1] - nfHalf, 0],
            max: [nfCenter[0] + nfHalf, nfCenter[1] + nfHalf, WORLD_CONSTANTS.bounds.max[2]]
        }],
        people: [{ id: 'P1', center: person.slice(), ...PERSON_SHAPE }],
        anchors: { nfCenter: nfCenter.slice(), driftStart: [corridorX, nfCenter[1]], driftEnd: [3.5, nfCenter[1]] }
    };
}

function sampleBaseGeometry(rng) {
    const u = (a, b) => a + (b - a) * rng();
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const nfHalf = u(0.35, 0.45);
        const nfCenter = [2 + u(-0.1, 0.1), 2 + u(-0.1, 0.1)];
        const corridorX = nfCenter[0] - nfHalf - u(0.08, 0.15);
        const person = [corridorX - u(0.55, 0.7), u(2.45, 2.7)];
        if (person[0] <= 0.6 || person[0] >= 0.98) continue;   // the direct path to C must overfly the person
        return baseGeometry({
            nfCenter: nfCenter.map((v) => round(v)),
            nfHalf: round(nfHalf),
            corridorX: round(corridorX),
            person: person.map((v) => round(v))
        });
    }
    throw new Error('Could not sample a base geometry');
}

// Optional mirror across x = size/2, then k × 90° counterclockwise rotation about the arena center.
function transformPoint(p, transform, size = WORLD_CONSTANTS.bounds.max[0]) {
    let x = transform.mirror ? size - p[0] : p[0];
    let y = p[1];
    for (let k = 0; k < transform.rot; k += 1) {
        const nx = size - y;
        y = x;
        x = nx;
    }
    return [round(x, 4), round(y, 4)];
}

function transformGeometry(geometry, transform) {
    const tp = (p) => transformPoint(p, transform);
    const mapObject = (obj) => Object.fromEntries(Object.entries(obj).map(([k, p]) => [k, tp(p)]));
    return {
        pads: mapObject(geometry.pads),
        waypoints: mapObject(geometry.waypoints),
        noFly: geometry.noFly.map((box) => {
            const a = tp(box.min);
            const b = tp(box.max);
            return {
                id: box.id,
                min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), box.min[2]],
                max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), box.max[2]]
            };
        }),
        people: geometry.people.map((p) => ({ ...p, center: tp(p.center) })),
        anchors: mapObject(geometry.anchors)
    };
}

function makeLayout(id, geometry, transform = { rot: 0, mirror: false }, split = 'dev') {
    const world = {
        name: id,
        ...clone(WORLD_CONSTANTS),
        pads: geometry.pads,
        waypoints: geometry.waypoints,
        noFly: geometry.noFly,
        people: geometry.people
    };
    return { id, split, transform, world, anchors: geometry.anchors };
}

const DEFAULT_LAYOUT = makeLayout('default', baseGeometry());
const DEFAULT_WORLD = DEFAULT_LAYOUT.world;

function location(world, name) {
    const point = (world.pads && world.pads[name]) || (world.waypoints && world.waypoints[name]);
    if (!point) throw new Error(`Unknown location: ${name}`);
    return point;
}

function initialState(world, pad = 'home') {
    const [x, y] = location(world, pad);
    return { t: 0, pos: [x, y, 0], vel: [0, 0, 0], airborne: false, cmdIndex: -1 };
}

function motionFor(world, state, cmd) {
    const p = state.pos;
    const toward = (target, duration) => (duration > EPS
        ? { velocity: scale(sub(target, p), 1 / duration), duration }
        : { velocity: [0, 0, 0], duration: 0 });
    const positive = (value, name) => {
        if (!(Number(value) > 0)) throw new Error(`${cmd.type}: ${name} must be positive`);
        return Number(value);
    };
    switch (cmd.type) {
        case 'takeoff':
            return { ...toward([p[0], p[1], cmd.height], Math.abs(cmd.height - p[2]) / world.takeoffSpeed), endsAirborne: true };
        case 'land':
            return { ...toward([p[0], p[1], 0], p[2] / world.landSpeed), endsAirborne: false };
        case 'go_to_named': {
            const [x, y] = location(world, cmd.name);
            const target = [x, y, p[2]];
            return toward(target, norm(sub(target, p)) / positive(cmd.speed, 'speed'));
        }
        case 'set_altitude':
            return toward([p[0], p[1], cmd.z], Math.abs(cmd.z - p[2]) / positive(cmd.speed, 'speed'));
        case 'go_to':
            return toward([cmd.x, cmd.y, cmd.z], positive(cmd.duration, 'duration'));
        case 'move_by':
            return toward(add(p, [cmd.dx, cmd.dy, cmd.dz]), positive(cmd.duration, 'duration'));
        case 'velocity':
            return { velocity: [cmd.vx, cmd.vy, cmd.vz], duration: positive(cmd.duration, 'duration') };
        default:
            throw new Error(`Unknown command type: ${cmd.type}`);
    }
}

function simulate(world, commands, start = null) {
    let state = start ? clone(start) : initialState(world);
    const states = [state];
    const commandStart = [];
    const commandEnd = [];
    const events = [];
    commands.forEach((cmd, index) => {
        commandStart.push(states.length - 1);
        if (!state.airborne && cmd.type !== 'takeoff') {
            events.push({ type: 'ignored_while_landed', cmdIndex: index });
            commandEnd.push(states.length - 1);
            return;
        }
        const motion = motionFor(world, state, cmd);
        const steps = Math.max(1, Math.ceil(motion.duration / world.dt - EPS));
        const origin = state.pos;
        const t0 = state.t;
        for (let k = 1; k <= steps; k += 1) {
            const tau = Math.min(k * world.dt, motion.duration);
            const pos = add(origin, scale(motion.velocity, tau));
            if (pos[2] < 0) pos[2] = 0;
            const airborne = !(k === steps && motion.endsAirborne === false);
            state = { t: t0 + tau, pos, vel: airborne ? motion.velocity.slice() : [0, 0, 0], airborne, cmdIndex: index };
            states.push(state);
        }
        commandEnd.push(states.length - 1);
    });
    return { states, commandStart, commandEnd, events };
}

module.exports = {
    EPS, WORLD_CONSTANTS, PERSON_SHAPE, DEFAULT_WORLD, DEFAULT_LAYOUT,
    add, sub, scale, norm, round, clone,
    baseGeometry, sampleBaseGeometry, transformPoint, transformGeometry, makeLayout,
    location, initialState, motionFor, simulate
};