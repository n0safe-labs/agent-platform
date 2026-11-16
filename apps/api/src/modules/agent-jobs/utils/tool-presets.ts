import { NATIVE_TOOLS } from '@agent-platform/plugin-sdk';

/**
 * How much of the agent's own toolbox a project hands out. A harness may narrow the tools too (a plan mode); when both
 * speak, the run gets what both allow. MCP tools are not affected: they come from servers the operator enabled.
 */
export const TOOL_PRESETS = ['full', 'no-shell', 'read-only'] as const;
export type ToolPreset = (typeof TOOL_PRESETS)[number];
export const isToolPreset = (value: unknown): value is ToolPreset => typeof value === 'string' && (TOOL_PRESETS as readonly string[]).includes(value);

const LOOK = ['list_files', 'read_file', 'search', 'find_files', 'git_status', 'git_diff', 'todo_write'];

export const toolPresetOf = (config: { toolPreset?: string | null } | null | undefined): ToolPreset => (isToolPreset(config?.toolPreset) ? config.toolPreset : 'full');

/** What a preset allows: `tools` null means "all of them". */
export function presetTools(preset: ToolPreset): { tools: string[] | null; readOnly: boolean } {
    if (preset === 'read-only') return { tools: [...LOOK], readOnly: true };
    if (preset === 'no-shell') return { tools: NATIVE_TOOLS.filter((name) => name !== 'run_command'), readOnly: false };
    return { tools: null, readOnly: false };
}

/**
 * The tools both the harness and the preset allow. Null means no restriction. When the two share nothing the preset wins:
 * a project's safety setting is never traded away because a harness asked for something else.
 */
export function narrowTools(harness: readonly string[] | null | undefined, preset: readonly string[] | null | undefined): string[] | null {
    const h = harness?.length ? harness : null;
    const p = preset?.length ? preset : null;
    if (!h) return p ? [...p] : null;
    if (!p) return [...h];
    const shared = h.filter((name) => p.includes(name));
    return shared.length ? shared : [...p];
}

/** A project's tool allow/deny lists (from the policy snapshot). Empty means no restriction. */
export interface ToolRules {
    allowed?: readonly string[];
    blocked?: readonly string[];
}

/** The worker's list parser treats an empty or invalid `AGENT_TOOLS` as "everything", so denying all must name nothing real. */
const NO_TOOLS = ['none'] as const;

const TOOL_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * The tools a project's allow/deny lists leave, on top of what the harness and preset already narrowed. Null means the rules
 * say nothing (the caller keeps what it had). A list that shares nothing with the current set wins: a safety setting is never
 * traded away, exactly like a preset.
 */
export function applyToolRules(tools: readonly string[] | null | undefined, rules: ToolRules, all: readonly string[]): string[] | null {
    const allowed = [...new Set((rules.allowed ?? []).filter((name) => TOOL_NAME.test(name)))];
    const blocked = new Set((rules.blocked ?? []).filter((name) => TOOL_NAME.test(name)));
    const restrictive = (rules.allowed ?? []).length > 0 || blocked.size > 0;
    if (!restrictive) return tools ? [...tools] : null;
    // An allow-list of only the "nothing is allowed" sentinel (or junk) means no tool at all.
    if ((rules.allowed ?? []).length > 0 && !allowed.length) return [...NO_TOOLS];
    const base = tools?.length ? [...tools] : [...all];
    let kept = base;
    if (allowed.length) {
        const shared = base.filter((name) => allowed.includes(name));
        kept = shared.length ? shared : allowed;
    }
    kept = kept.filter((name) => !blocked.has(name));
    return kept.length ? kept : [...NO_TOOLS];
}
