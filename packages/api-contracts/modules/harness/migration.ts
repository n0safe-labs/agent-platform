import { harnessSpecSchema, type HarnessSpec } from './spec';

/**
 * Schema migration assistant: read a legacy or incomplete harness document, name every missing or renamed field, and
 * build the deterministic normalized spec. Pure and idempotent: running it twice produces no further steps.
 */

export interface HarnessMigrationStep {
    path: string;
    before: unknown;
    after: unknown;
    reason: string;
}

export interface HarnessMigrationPlan {
    ok: boolean;
    /** The normalized spec; null when the document is not an object at all. */
    spec: HarnessSpec | null;
    steps: HarnessMigrationStep[];
    /** Legacy field names that were renamed or dropped, for the UI's warning list. */
    legacyFields: string[];
    issues: string[];
}

const LEGACY_NAMES = new Set([
    'needs',
    'dependsOn',
    'requiresPhases',
    'toolAllowlist',
    'toolDenylist',
    'stopWhen',
    'requiresApproval',
    'output',
    'phasesRequire',
]);

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
/** Structural equality, so a second migration run over a normalized document reports no steps. */
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** `1` → `1.0.0`, `1.2` → `1.2.0`, anything unparseable → `1.0.0`. */
export function normalizeHarnessVersion(value: unknown): string {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) value = String(value);
    if (typeof value !== 'string') return '1.0.0';
    const parts = value.trim().split('.').map((part) => Number.parseInt(part, 10));
    if (parts.length === 0 || parts.some((part) => !Number.isFinite(part) || part < 0)) return '1.0.0';
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0].join('.');
}

function asStringList(value: unknown): string[] | null {
    if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
    if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim());
    return null;
}

/** Normalize a phase in place and record what changed. */
function migratePhase(phase: Record<string, unknown>, index: number, steps: HarnessMigrationStep[], legacyFields: Set<string>): void {
    const at = `phases.${index}`;
    const set = (field: string, value: unknown, reason: string): void => {
        const before = phase[field];
        if (same(before, value)) return;
        phase[field] = value;
        steps.push({ path: `${at}.${field}`, before, after: value, reason });
    };

    if (typeof phase.name !== 'string' || phase.name.trim() === '') set('name', String(phase.id ?? `phase-${index + 1}`), 'phase name was missing');
    if (typeof phase.prompt !== 'string') set('prompt', '', 'phase prompt was missing');

    const aliases = ['needs', 'dependsOn', 'requiresPhases', 'phasesRequire'] as const;
    if (phase.requires === undefined) {
        const alias = aliases.find((name) => phase[name] !== undefined);
        if (alias) {
            legacyFields.add(alias);
            const requires = asStringList(phase[alias]);
            if (requires) set('requires', requires, `"${alias}" was renamed to "requires"`);
            delete phase[alias];
        }
    } else if (!Array.isArray(phase.requires)) {
        set('requires', asStringList(phase.requires) ?? [], 'phase prerequisites must be a list');
    }

    if (phase.tools === undefined) {
        const allow = asStringList(phase.toolAllowlist);
        const deny = asStringList(phase.toolDenylist);
        if (allow || deny) {
            if (allow) legacyFields.add('toolAllowlist');
            if (deny) legacyFields.add('toolDenylist');
            phase.tools = { allow: allow ?? [], deny: deny ?? [], approval: [] };
            steps.push({ path: `${at}.tools`, before: undefined, after: phase.tools, reason: 'flat tool lists became the tools object' });
        }
    } else if (Array.isArray(phase.tools)) {
        const allow = asStringList(phase.tools) ?? [];
        set('tools', { allow, deny: [], approval: [] }, 'a flat tool list became an allowlist');
    } else if (isRecord(phase.tools)) {
        const tools = phase.tools;
        if (!Array.isArray(tools.approval)) tools.approval = [];
        delete phase.toolAllowlist;
        delete phase.toolDenylist;
    }

    if (phase.budgets === undefined) {
        const budgets: Record<string, unknown> = {};
        if (typeof phase.maxSteps === 'number') budgets.maxSteps = phase.maxSteps;
        if (typeof phase.maxMinutes === 'number') budgets.maxMinutes = phase.maxMinutes;
        if (typeof phase.maxTokens === 'number') budgets.maxTokens = phase.maxTokens;
        if (typeof phase.maxCostUsd === 'number') budgets.maxCostUsd = phase.maxCostUsd;
        if (Object.keys(budgets).length > 0) {
            set('budgets', budgets, 'flat budget fields became the budgets object');
            for (const field of ['maxSteps', 'maxMinutes', 'maxTokens', 'maxCostUsd']) delete phase[field];
        }
    }

    if (phase.outputContract === undefined) {
        const output = phase.output;
        if (typeof output === 'string') {
            legacyFields.add('output');
            set('outputContract', { format: output === 'patch' || output === 'json' || output === 'markdown' ? output : 'text', fields: [], schema: '' }, '"output" was renamed to "outputContract"');
            delete phase.output;
        } else if (Array.isArray(output)) {
            legacyFields.add('output');
            set('outputContract', { format: 'json', fields: asStringList(output) ?? [], schema: '' }, '"output" became an output contract');
            delete phase.output;
        } else if (isRecord(output)) {
            legacyFields.add('output');
            set('outputContract', output, '"output" was renamed to "outputContract"');
            delete phase.output;
        }
    }

    if (phase.stopConditions === undefined && phase.stopWhen !== undefined) {
        legacyFields.add('stopWhen');
        const values = asStringList(phase.stopWhen) ?? [];
        set(
            'stopConditions',
            values.map((value) => ({ kind: 'custom', value, description: '' })),
            '"stopWhen" became stop conditions',
        );
        delete phase.stopWhen;
    }

    if (phase.approval === undefined && phase.requiresApproval !== undefined) {
        legacyFields.add('requiresApproval');
        set('approval', phase.requiresApproval ? 'before' : 'none', '"requiresApproval" became "approval"');
        delete phase.requiresApproval;
    }

    if (phase.capabilities === undefined) {
        const mcp = asStringList(phase.mcp);
        const skills = asStringList(phase.skills);
        if (mcp || skills) {
            set('capabilities', { mcp: mcp ?? [], skills: skills ?? [] }, 'phase MCP/skills lists moved into the capabilities object');
            delete phase.mcp;
            delete phase.skills;
        }
    }

    if (phase.when !== undefined && typeof phase.when !== 'string') set('when', '', 'a phase condition must be text');
}

/** Detect and normalize legacy or incomplete fields. Deterministic; no document is read or written. */
export function planHarnessMigration(raw: unknown, options: { key?: string } = {}): HarnessMigrationPlan {
    const steps: HarnessMigrationStep[] = [];
    const legacyFields = new Set<string>();
    if (!isRecord(raw)) {
        return { ok: false, spec: null, steps, legacyFields: [], issues: ['the document is not a JSON object'] };
    }

    const data = clone(raw);
    const set = (field: string, value: unknown, reason: string): void => {
        const before = data[field];
        if (same(before, value)) return;
        data[field] = value;
        steps.push({ path: field, before, after: value, reason });
    };
    for (const key of Object.keys(data)) if (LEGACY_NAMES.has(key)) legacyFields.add(key);

    const derived =
        (typeof data.name === 'string' ? data.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : '') || 'harness';
    const id = typeof data.id === 'string' && data.id.trim() !== '' ? data.id.trim() : (options.key ?? derived);
    if (data.id !== id) set('id', id, 'harness id was missing or empty');
    if (typeof data.name !== 'string' || data.name.trim() === '') set('name', id, 'harness name was missing');
    if (typeof data.description !== 'string') set('description', '', 'description was missing');

    const version = normalizeHarnessVersion(data.version);
    if (data.version !== version) set('version', version, 'version must be semver');

    if (!Array.isArray(data.phases)) set('phases', [], 'phases must be a list');
    const phases = Array.isArray(data.phases) ? data.phases : [];
    const phaseIds: string[] = [];
    phases.forEach((entry, index) => {
        if (!isRecord(entry)) {
            phases[index] = { id: `phase-${index + 1}`, name: `Phase ${index + 1}`, prompt: '' };
            steps.push({ path: `phases.${index}`, before: entry, after: phases[index], reason: 'a phase must be an object' });
            return;
        }
        migratePhase(entry, index, steps, legacyFields);
        const phaseId = typeof entry.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : `phase-${index + 1}`;
        if (entry.id !== phaseId) {
            steps.push({ path: `phases.${index}.id`, before: entry.id, after: phaseId, reason: 'phase id was missing' });
            entry.id = phaseId;
        }
        phaseIds.push(phaseId);
    });

    if (data.tools === undefined) {
        const allow = asStringList(data.toolAllowlist);
        const deny = asStringList(data.toolDenylist);
        if (allow || deny) {
            if (allow) legacyFields.add('toolAllowlist');
            if (deny) legacyFields.add('toolDenylist');
            set('tools', { allow: allow ?? [], deny: deny ?? [], approval: [] }, 'flat tool lists became the tools object');
            delete data.toolAllowlist;
            delete data.toolDenylist;
        }
    } else if (Array.isArray(data.tools)) {
        set('tools', { allow: asStringList(data.tools) ?? [], deny: [], approval: [] }, 'a flat tool list became an allowlist');
    }

    for (const field of ['mcp', 'skills', 'requiredCapabilities'] as const) {
        const normalized = asStringList(data[field]);
        if (normalized) set(field, normalized, `${field} must be a list`);
    }

    if (data.knowledge !== undefined && typeof data.knowledge === 'string') {
        set('knowledge', { sources: [data.knowledge], query: '', maxChars: 12_000 }, 'a knowledge name became a knowledge block');
    }
    if (data.model !== undefined && typeof data.model === 'string') set('model', { model: data.model }, 'a model name became a model object');
    if (data.subagents !== undefined && typeof data.subagents === 'number') {
        set('subagents', { enabled: data.subagents > 0, max: Math.max(0, data.subagents) }, 'a sub-agent count became the subagents policy');
    }
    if (data.metadata !== undefined && !isRecord(data.metadata)) set('metadata', {}, 'metadata must be an object');

    if (Array.isArray(data.variables) === false) {
        if (isRecord(data.variables)) {
            set(
                'variables',
                Object.entries(data.variables).map(([name, fallback]) => ({ name, default: typeof fallback === 'string' || typeof fallback === 'number' || typeof fallback === 'boolean' ? fallback : null })),
                'a variable map became the variables list',
            );
        } else if (data.variables !== undefined) {
            set('variables', [], 'variables must be a list');
        }
    }

    if (data.completion === undefined) {
        set(
            'completion',
            { requirePhases: phaseIds, requireOutputs: [], criteria: [], verifyCommand: '' },
            'a completion contract was derived from the declared phases',
        );
    } else if (typeof data.completion === 'string') {
        set('completion', { requirePhases: [], requireOutputs: [], criteria: [data.completion], verifyCommand: '' }, 'a completion string became a contract');
    } else if (Array.isArray(data.completion)) {
        set('completion', { requirePhases: [], requireOutputs: [], criteria: asStringList(data.completion) ?? [], verifyCommand: '' }, 'completion criteria became a contract');
    }

    if (data.maxSteps === undefined) {
        const legacy = isRecord(data.budgets) ? data.budgets.maxSteps : undefined;
        set('maxSteps', typeof legacy === 'number' ? legacy : 0, 'harness max steps was missing');
    }

    const parsed = harnessSpecSchema.safeParse(data);
    return {
        ok: parsed.success,
        spec: parsed.success ? parsed.data : null,
        steps,
        legacyFields: [...legacyFields].sort(),
        issues: parsed.success ? [] : parsed.error.issues.slice(0, 10).map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`),
    };
}
