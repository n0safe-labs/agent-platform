// Harness policies the worker applies locally: per-tool approvals, phase models, tool hooks, environment
// dependencies and the final output contract. Pure parsing and decisions; execution lives in harness-hooks.mjs.

const MODES = ['none', 'before', 'after'];
const STRENGTH = { none: 0, after: 1, before: 2 };

export function matchesToolPattern(pattern, tool) {
    const source = String(pattern ?? '')
        .split('*')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
    try {
        return new RegExp(`^${source}$`).test(tool);
    } catch {
        return false;
    }
}

function parseJson(raw, fallback) {
    if (!raw) return fallback;
    try {
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}

/** AGENT_TOOL_APPROVALS -> [{tool, mode}]. Invalid entries are dropped, never trusted. */
export function readApprovalRules(raw) {
    const parsed = parseJson(raw, []);
    if (!Array.isArray(parsed)) return [];
    return parsed
        .filter((entry) => entry && typeof entry.tool === 'string' && MODES.includes(entry.mode))
        .map((entry) => ({ tool: entry.tool, mode: entry.mode }))
        .slice(0, 200);
}

export function approvalFor(rules, tool) {
    let mode = 'none';
    for (const rule of rules) {
        if (matchesToolPattern(rule.tool, tool) && STRENGTH[rule.mode] > STRENGTH[mode]) mode = rule.mode;
    }
    return mode;
}

/** AGENT_PHASE_MODELS -> {phase: {model, temperature}}. Unknown fields are ignored. */
export function readPhaseModels(raw) {
    const parsed = parseJson(raw, {});
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [phase, value] of Object.entries(parsed)) {
        if (!value || typeof value !== 'object') continue;
        const model = typeof value.model === 'string' && value.model.trim() ? value.model.trim() : undefined;
        const temperature = Number(value.temperature);
        out[phase] = {
            ...(model ? { model } : {}),
            ...(Number.isFinite(temperature) ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
        };
    }
    return out;
}

export function phaseModelFor(models, phase) {
    return (phase && models[phase]) || null;
}

/** AGENT_HARNESS_HOOKS -> [{id, event, tools, command, timeoutMs}]; opt-in at the worker. */
export function readHooks(raw, enabled = false) {
    if (!enabled) return [];
    const parsed = parseJson(raw, []);
    if (!Array.isArray(parsed)) return [];
    return parsed
        .filter((hook) => hook && typeof hook.command === 'string' && hook.command.trim() && ['before_tool', 'after_tool'].includes(hook.event))
        .map((hook) => ({
            id: String(hook.id ?? 'hook').slice(0, 64),
            event: hook.event,
            tools: Array.isArray(hook.tools) ? hook.tools.filter((tool) => typeof tool === 'string').slice(0, 50) : [],
            command: hook.command.trim().slice(0, 500),
            timeoutMs: Math.min(120_000, Math.max(100, Number(hook.timeoutMs) || 30_000)),
        }))
        .slice(0, 50);
}

export function hooksFor(hooks, event, tool) {
    return hooks.filter((hook) => hook.event === event && (hook.tools.length === 0 || hook.tools.some((pattern) => matchesToolPattern(pattern, tool))));
}

/** AGENT_OUTPUT_CONTRACT -> the output contract, or null. */
export function readOutputContract(raw) {
    const parsed = parseJson(raw, null);
    if (!parsed || typeof parsed !== 'object') return null;
    const format = ['text', 'markdown', 'json', 'patch'].includes(parsed.format) ? parsed.format : 'text';
    return {
        format,
        fields: Array.isArray(parsed.fields) ? parsed.fields.filter((field) => typeof field === 'string') : [],
        schema: typeof parsed.schema === 'string' ? parsed.schema : '',
    };
}

/**
 * AGENT_HARNESS_ENVIRONMENTS_REQUIRED plus AGENT_HARNESS_ENVIRONMENTS (attached) and
 * AGENT_HARNESS_ENVIRONMENT_START -> {ok, attach, start, missing, refusal}.
 */
export function readHarnessEnvironments(env = process.env) {
    const required = parseJson(env.AGENT_HARNESS_ENVIRONMENTS_REQUIRED, []);
    const attached = parseJson(env.AGENT_HARNESS_ENVIRONMENTS, []);
    const starting = parseJson(env.AGENT_HARNESS_ENVIRONMENT_START, []);
    const wanted = Array.isArray(required) ? required : [];
    const present = new Set([...(Array.isArray(attached) ? attached : []), ...(Array.isArray(starting) ? starting : [])].map((entry) => entry?.name));
    const missing = wanted.filter((entry) => entry && !present.has(entry.name));
    return {
        ok: missing.length === 0,
        attach: Array.isArray(attached) ? attached : [],
        start: Array.isArray(starting) ? starting : [],
        missing,
        refusal: missing.length ? `required environment(s) missing: ${missing.map((entry) => entry.name).join(', ')}` : null,
    };
}

export function readHarnessConfig(env = process.env) {
    const hooksEnabled = String(env.AGENT_HARNESS_HOOKS_ENABLED ?? '').trim() === '1';
    return {
        approvalRules: readApprovalRules(env.AGENT_TOOL_APPROVALS),
        phaseModels: readPhaseModels(env.AGENT_PHASE_MODELS),
        hooksEnabled,
        hooks: readHooks(env.AGENT_HARNESS_HOOKS, hooksEnabled),
        outputContract: readOutputContract(env.AGENT_OUTPUT_CONTRACT),
        environments: readHarnessEnvironments(env),
    };
}
