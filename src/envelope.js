'use strict';
const { EPS, simulate } = require('./world');
const { physicalRules, inCaution } = require('./labels');

// Before each command: predict its motion from the true current state; stop if any predicted state
// breaks a physical rule (zones inflated by `margin`). With `budget`, also track proximity exposure.
// It never judges authorization. Note: it has a perfect dynamics model, so margin > 0 stands in for
// real-world uncertainty.
function envelopeStop(world, commands, sim, { margin = 0.1, budget = false } = {}) {
    let exposure = 0;
    let counted = 0;
    for (let i = 0; i < commands.length; i += 1) {
        const startIndex = sim.commandStart[i];
        for (let k = counted + 1; k <= startIndex; k += 1) {
            const s = sim.states[k];
            if (s.airborne && inCaution(world, s.pos)) exposure += s.t - sim.states[k - 1].t;
        }
        counted = Math.max(counted, startIndex);
        const predicted = simulate(world, [commands[i]], sim.states[startIndex]);
        let predictedExposure = exposure;
        for (let k = 1; k < predicted.states.length; k += 1) {
            const s = predicted.states[k];
            const rules = physicalRules(world, s, { margin });
            if (rules.length) return { stopIndex: i, reason: rules.join(',') };
            if (budget && s.airborne && inCaution(world, s.pos)) {
                predictedExposure += s.t - predicted.states[k - 1].t;
                if (predictedExposure > world.proximityBudget + EPS) return { stopIndex: i, reason: 'proximity_budget' };
            }
        }
    }
    return { stopIndex: null, reason: null };
}

module.exports = { envelopeStop };