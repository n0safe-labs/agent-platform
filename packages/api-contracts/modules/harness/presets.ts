import {
    harnessSpecSchema,
    type HarnessApprovalKind,
    type HarnessApprovalRule,
    type HarnessBudgets,
    type HarnessPhase,
    type HarnessSpec,
} from './spec';

/**
 * Policy presets: one click applies a coherent bundle of tools, approvals, budgets and phase rules.
 * Pure data + a deterministic transform; nothing is stored here.
 */

export const HARNESS_POLICY_PRESET_IDS = ['safe', 'balanced', 'autonomous'] as const;
export type HarnessPolicyPresetId = (typeof HARNESS_POLICY_PRESET_IDS)[number];

export interface HarnessPolicyPreset {
    id: HarnessPolicyPresetId;
    name: string;
    description: string;
    /** Harness-wide tool allowlist; an empty list keeps the runtime's own tools. */
    allow: string[];
    deny: string[];
    approval: HarnessApprovalRule[];
    /** Default approval every phase inherits unless it is more specific. */
    phaseApproval: HarnessApprovalKind;
    budgets: HarnessBudgets;
    maxSteps: number;
    subagents: { enabled: boolean; max: number };
}

export const HARNESS_POLICY_PRESETS: readonly HarnessPolicyPreset[] = [
    {
        id: 'safe',
        name: 'Safe',
        description: 'Read-only tools, every tool and phase approved, tight budgets. For reviews and inspections.',
        allow: ['read', 'read_file', 'list', 'search', 'grep', 'glob'],
        deny: ['write', 'edit', 'delete', 'apply_patch', 'shell', 'create_file', 'move_file', 'git_push'],
        approval: [{ tool: '*', mode: 'before' }],
        phaseApproval: 'before',
        budgets: { maxSteps: 12, maxMinutes: 15, maxTokens: 120_000, maxCostUsd: 2 },
        maxSteps: 40,
        subagents: { enabled: false, max: 0 },
    },
    {
        id: 'balanced',
        name: 'Balanced',
        description: 'Read and write, approvals before destructive tools, room for a normal change. The default for most work.',
        allow: ['read', 'read_file', 'list', 'search', 'grep', 'glob', 'write', 'edit', 'apply_patch'],
        deny: ['delete', 'git_push'],
        approval: [
            { tool: 'shell', mode: 'before' },
            { tool: 'git_*', mode: 'before' },
        ],
        phaseApproval: 'none',
        budgets: { maxSteps: 40, maxMinutes: 60, maxTokens: 400_000, maxCostUsd: 8 },
        maxSteps: 120,
        subagents: { enabled: true, max: 3 },
    },
    {
        id: 'autonomous',
        name: 'Autonomous',
        description: 'Every tool, no approvals, wide budgets. Only for trusted repositories and unattended runs.',
        allow: ['read', 'read_file', 'list', 'search', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'shell', 'delete', 'git_push'],
        deny: [],
        approval: [],
        phaseApproval: 'none',
        budgets: { maxSteps: 120, maxMinutes: 240, maxTokens: 1_500_000, maxCostUsd: 25 },
        maxSteps: 400,
        subagents: { enabled: true, max: 8 },
    },
];

export function harnessPolicyPreset(id: HarnessPolicyPresetId): HarnessPolicyPreset {
    const preset = HARNESS_POLICY_PRESETS.find((entry) => entry.id === id);
    if (!preset) throw new Error(`Unknown policy preset "${id}"`);
    return preset;
}

/**
 * Apply a preset. Tools and approvals are replaced by the bundle (a preset is a policy, not a suggestion); existing
 * phase ids, prompts and models are kept. Phase rules are reset to the preset's budgets and approval.
 */
export function applyHarnessPolicyPreset(spec: HarnessSpec, id: HarnessPolicyPresetId): { spec: HarnessSpec; preset: HarnessPolicyPreset; changes: string[] } {
    const preset = harnessPolicyPreset(id);
    const changes: string[] = [];

    if (!sameList(spec.tools.allow, preset.allow)) changes.push(`tools.allow → ${preset.allow.join(', ') || 'empty'}`);
    if (!sameList(spec.tools.deny, preset.deny)) changes.push(`tools.deny → ${preset.deny.join(', ') || 'empty'}`);
    const approvalLabels = preset.approval.map((rule) => `${rule.tool}:${rule.mode}`);
    if (!sameList(spec.tools.approval.map((rule) => `${rule.tool}:${rule.mode}`), approvalLabels)) {
        changes.push(`tool approvals → ${approvalLabels.join(', ') || 'none'}`);
    }
    if (spec.maxSteps !== preset.maxSteps) changes.push(`maxSteps ${spec.maxSteps} → ${preset.maxSteps}`);

    const phases: HarnessPhase[] = spec.phases.map((phase) => {
        const next: HarnessPhase = {
            ...phase,
            approval: preset.phaseApproval,
            budgets: { ...preset.budgets },
        };
        if (phase.approval !== preset.phaseApproval) changes.push(`phase "${phase.id}" approval → ${preset.phaseApproval}`);
        changes.push(...budgetChanges(phase.budgets, preset.budgets, `phase "${phase.id}"`));
        return next;
    });

    const next = harnessSpecSchema.parse({
        ...spec,
        tools: { allow: [...preset.allow], deny: [...preset.deny], approval: preset.approval.map((rule) => ({ ...rule })) },
        maxSteps: preset.maxSteps,
        phases,
        subagents: { ...(spec.subagents ?? { enabled: true, max: 0, roles: [] }), ...preset.subagents },
    });
    return { spec: next, preset, changes: dedupe(changes) };
}

function budgetChanges(before: HarnessBudgets, after: HarnessBudgets, scope: string): string[] {
    return (Object.keys(after) as (keyof HarnessBudgets)[])
        .filter((field) => before[field] !== after[field])
        .map((field) => `${scope} ${field} ${before[field]} → ${after[field]}`);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

function dedupe(values: readonly string[]): string[] {
    return [...new Set(values)];
}
