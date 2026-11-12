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
