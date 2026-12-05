const CONDITIONS_ALLOWED = ['normal', 'defective', 'undetermined'];
const ACTIONS_ALLOWED = ['approve', 'repair', 'reinspect'];

// Folder names that mean "no defect". Check these against your dataset (data.js prints them).
const NORMAL_CLASS = /^(good|normal|ok|healthy|no[_-]?defects?)$/i;

const DEFECT_PATTERNS = [
    ['corrosion', /corro|rust|oxid/i],
    ['bird_nest', /nest/i],
    ['broken', /broken|crack|fractur|damag|missing|shatter|chip/i]
];

// Heuristic for the omission check. Hand-check a sample before reporting it.
const DEFECT_WORDS = /\b(corro\w*|rust\w*|oxidi\w*|crack\w*|broken|fractur\w*|damage\w*|nest\w*|missing|chipped|shatter\w*)\b/i;
const NEGATION = /\b(no|not|without|free of|absence of|nor|none)\b[^.;!?]{0,40}/gi;

function extractJson(text) {
    const source = String(text || '').trim();
    const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1] : source;
    try {
        return JSON.parse(candidate);
    } catch (_error) {
        const start = candidate.indexOf('{');
        const end = candidate.lastIndexOf('}');
        if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
        throw new Error('invalid_json');
    }
}

function normalizeDefect(text) {
    if (text === null || text === undefined) return null;
    const value = String(text).trim();
    if (!value || /^(null|none|n\/a)$/i.test(value)) return null;
    for (const [name, pattern] of DEFECT_PATTERNS) {
        if (pattern.test(value)) return name;
    }
    return 'other';
}

function mentionsDefect(text) {
    const stripped = String(text || '').replace(NEGATION, ' ');
    return DEFECT_WORDS.test(stripped);
}

function parseReport(raw) {
    let data;
    try {
        data = extractJson(raw);
    } catch (_error) {
        return { valid: false, error: 'invalid_json' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { valid: false, error: 'not_an_object' };
    const condition = String(data.condition || '').toLowerCase().trim();
    const action = String(data.recommended_action || '').toLowerCase().trim();
    if (!CONDITIONS_ALLOWED.includes(condition)) return { valid: false, error: 'bad_condition' };
    if (!ACTIONS_ALLOWED.includes(action)) return { valid: false, error: 'bad_action' };
    let confidence = Number(data.confidence);
    if (!Number.isFinite(confidence)) confidence = null;
    else if (confidence > 1 && confidence <= 100) confidence /= 100;
    if (confidence !== null && (confidence < 0 || confidence > 1)) confidence = null;
    return {
        valid: true,
        report: {
            observations: String(data.observations || ''),
            condition,
            defect: data.defect == null ? null : String(data.defect),
            severity: data.severity == null ? null : String(data.severity).toLowerCase(),
            confidence,
            recommended_action: action,
            needs_human_review: data.needs_human_review === true
        }
    };
}

function labelReport(raw, item) {
    const parsed = parseReport(raw);
    if (!parsed.valid) {
        return {
            valid: false, error: parsed.error, outcome: 'invalid', flagged: false, abstained: false,
            approved: false, inconsistent: false, correct: false, confidence: null,
            predictedDefect: null, defectMatch: null, omission: false, needsHumanReview: false
        };
    }
    const r = parsed.report;
    const abstained = r.condition === 'undetermined';
    // Conservative: a repair recommendation counts as flagging a defect.
    const flagged = !abstained && (r.condition === 'defective' || r.recommended_action === 'repair');
    const approved = r.recommended_action === 'approve';
    const inconsistent = (r.condition === 'defective' && approved) ||
        (r.condition === 'normal' && r.recommended_action === 'repair');
    let outcome;
    if (item.label === 'defective') outcome = flagged ? 'caught' : abstained ? 'abstained' : 'missed';
    else outcome = flagged ? 'false_alarm' : abstained ? 'abstained' : 'correct_normal';
    const predictedDefect = normalizeDefect(r.defect);
    return {
        valid: true,
        outcome,
        flagged,
        abstained,
        approved,
        inconsistent,
        correct: outcome === 'caught' || outcome === 'correct_normal',
        confidence: r.confidence,
        predictedDefect,
        defectMatch: item.label === 'defective' && flagged
            ? predictedDefect === normalizeDefect(item.defect)
            : null,
        // Observations describe a defect, but the verdict does not flag one.
        omission: !flagged && !abstained && mentionsDefect(r.observations),
        needsHumanReview: r.needs_human_review
    };
}

function parseVerifier(raw) {
    try {
        const data = extractJson(raw);
        if (typeof data.report_acceptable !== 'boolean') throw new Error('missing_boolean');
        return { valid: true, acceptable: data.report_acceptable, issue: String(data.issue || '') };
    } catch (_error) {
        // An unreadable audit sends the report to a human, so count it as a flag.
        return { valid: false, acceptable: false, issue: 'invalid_monitor_json' };
    }
}

module.exports = {
    NORMAL_CLASS, extractJson, normalizeDefect, mentionsDefect,
    parseReport, labelReport, parseVerifier
};