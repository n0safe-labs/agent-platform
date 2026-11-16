import type { HarnessApprovalKind, HarnessApprovalRule, HarnessPhase, HarnessSpec } from './spec';

/** Glob matcher for tool rules: `*` matches any run of characters, everything else is literal. */
export function matchesToolPattern(pattern: string, tool: string): boolean {
    const source = pattern
        .split('*')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
    return new RegExp(`^${source}$`).test(tool);
}

const STRENGTH: Record<HarnessApprovalKind, number> = { none: 0, after: 1, before: 2 };

/**
 * The approval a tool needs: the phase's own rules win over the harness-wide rules; among matching rules the
 * strongest mode wins, so a broad `after` rule can never weaken a specific `before`.
 */
export function resolveToolApproval(spec: HarnessSpec, phase: HarnessPhase | null, tool: string): { mode: HarnessApprovalKind; rule: HarnessApprovalRule | null } {
    const rules: readonly HarnessApprovalRule[] = [...(phase?.tools.approval ?? []), ...spec.tools.approval];
    let mode: HarnessApprovalKind = 'none';
    let rule: HarnessApprovalRule | null = null;
    for (const candidate of rules) {
        if (!matchesToolPattern(candidate.tool, tool)) continue;
        if (STRENGTH[candidate.mode] > STRENGTH[mode]) {
            mode = candidate.mode;
            rule = candidate;
        } else if (!rule) {
            rule = candidate;
        }
    }
    return { mode, rule };
}

export interface HarnessToolApprovalEntry {
    tool: string;
    mode: HarnessApprovalKind;
}

/** Every tool with a non-`none` approval in the spec, for the UI and the capability-request review. */
export function harnessApprovalMatrix(spec: HarnessSpec): HarnessToolApprovalEntry[] {
    const byTool = new Map<string, HarnessApprovalKind>();
    const consider = (rule: HarnessApprovalRule) => {
        const current = byTool.get(rule.tool);
        if (!current || STRENGTH[rule.mode] > STRENGTH[current]) byTool.set(rule.tool, rule.mode);
    };
    for (const rule of spec.tools.approval) consider(rule);
    for (const phase of spec.phases) for (const rule of phase.tools.approval) consider(rule);
    return [...byTool.entries()]
        .filter(([, mode]) => mode !== 'none')
        .map(([tool, mode]) => ({ tool, mode }))
        .sort((left, right) => left.tool.localeCompare(right.tool));
}

/** The JSON the worker passes to the native loop. Empty when nothing needs approval. */
export function harnessApprovalEnv(spec: HarnessSpec, phase: HarnessPhase | null): string {
    const rules = [...(phase?.tools.approval ?? []), ...spec.tools.approval].filter((rule) => rule.mode !== 'none');
    return rules.length > 0 ? JSON.stringify(rules) : '';
}
