import { lintHarness, type HarnessLintCode, type HarnessLintIssue, type HarnessLintOptions } from './lint';
import { harnessSpecSchema, type HarnessCompletionContract, type HarnessSpec } from './spec';

export type HarnessLintFixKind =
    | 'add_completion'
    | 'remove_unknown_tool'
    | 'clamp_phase_budget'
    | 'raise_harness_budget'
    | 'remove_unknown_phase_reference';

/** A concrete before/after the Studio can show without applying anything. */
export interface HarnessLintFixPatch {
    path: string;
    before: unknown;
    after: unknown;
}

export type HarnessLintFixPayload =
    | { kind: 'add_completion'; completion: HarnessCompletionContract }
    | {
          kind: 'remove_unknown_tool';
          scope: 'harness-allow' | 'harness-deny' | 'phase-allow' | 'phase-deny';
          phaseId: string | null;
          tools: string[];
      }
    | { kind: 'clamp_phase_budget'; phaseId: string; maxSteps: number }
    | { kind: 'raise_harness_budget'; maxSteps: number }
    | { kind: 'remove_unknown_phase_reference'; target: 'requires' | 'completion'; phaseId: string | null; name: string };

export interface HarnessLintFix {
    /** Stable: recomputing the suggestions over the same spec yields the same ids, so an apply can name them. */
    id: string;
    code: HarnessLintCode;
    phaseId: string | null;
    title: string;
    description: string;
    patches: HarnessLintFixPatch[];
    payload: HarnessLintFixPayload;
}

export interface HarnessLintFixResult {
    spec: HarnessSpec;
    applied: string[];
    /** Ids that no longer matched anything, e.g. because another fix already removed the tool. */
    skipped: string[];
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

const phaseIdsOf = (spec: HarnessSpec): string[] => unique(spec.phases.map((phase) => phase.id));

function addFix(fixes: HarnessLintFix[], fix: Omit<HarnessLintFix, 'id'> & { id?: string }): void {
    const id = fix.id ?? `${fix.payload.kind}:${fix.phaseId ?? 'harness'}:${JSON.stringify(fix.payload)}`;
    if (fixes.some((existing) => existing.id === id)) return;
    fixes.push({ ...fix, id });
}

/**
 * One actionable patch per fixable lint issue. Unknown tools and budget conflicts need the same options
 * the lint run used; without `knownTools` no unknown-tool fix can be proposed.
 */
export function suggestHarnessLintFixes(spec: HarnessSpec, options: HarnessLintOptions = {}): HarnessLintFix[] {
    const issues = lintHarness(spec, options).issues;
    const fixes: HarnessLintFix[] = [];
    const known = new Set(options.knownTools ?? []);
    const phaseIds = phaseIdsOf(spec);
    const has = (code: HarnessLintCode): boolean => issues.some((issue) => issue.code === code);

    if (has('missing_completion_contract')) {
        const completion: HarnessCompletionContract = {
            requirePhases: phaseIds,
            requireOutputs: [],
            criteria: ['The task is complete'],
            verifyCommand: '',
        };
        addFix(fixes, {
            code: 'missing_completion_contract',
            phaseId: null,
            title: 'Add a completion contract',
            description: `Requires ${phaseIds.length > 0 ? `phase(s) ${phaseIds.join(', ')}` : 'no phase'} and one generic criterion.`,
            patches: [{ path: 'completion', before: spec.completion, after: completion }],
            payload: { kind: 'add_completion', completion },
        });
    }

    if (options.knownTools && options.knownTools.length > 0) {
        const removeTool = (
            scope: 'harness-allow' | 'harness-deny' | 'phase-allow' | 'phase-deny',
            phaseId: string | null,
            tools: string[],
            code: HarnessLintCode,
            path: string,
            before: readonly string[],
        ): void => {
            if (tools.length === 0) return;
            const after = before.filter((tool) => !tools.includes(tool));
            addFix(fixes, {
                code,
                phaseId,
                title: `Remove unknown tool${tools.length === 1 ? '' : 's'} ${tools.map((tool) => `"${tool}"`).join(', ')}`,
                description: `The runtime does not offer ${tools.map((tool) => `"${tool}"`).join(', ')}; the grant is dropped, not replaced.`,
                patches: [{ path, before: [...before], after }],
                payload: { kind: 'remove_unknown_tool', scope, phaseId, tools },
            });
        };

        removeTool(
            'harness-allow',
            null,
            spec.tools.allow.filter((tool) => !known.has(tool)),
            'unknown_tool',
            'tools.allow',
            spec.tools.allow,
        );
        removeTool(
            'harness-deny',
            null,
            spec.tools.deny.filter((tool) => !known.has(tool)),
            'unknown_tool',
            'tools.deny',
            spec.tools.deny,
        );
        for (const phase of spec.phases) {
            removeTool(
                'phase-allow',
                phase.id,
                phase.tools.allow.filter((tool) => !known.has(tool)),
                'unknown_tool',
                `phases.${phase.id}.tools.allow`,
                phase.tools.allow,
            );
            removeTool(
                'phase-deny',
                phase.id,
                phase.tools.deny.filter((tool) => !known.has(tool)),
                'unknown_tool',
                `phases.${phase.id}.tools.deny`,
                phase.tools.deny,
            );
        }
    }

    if (has('budget_conflict')) {
        for (const phase of spec.phases) {
            if (spec.maxSteps <= 0 || phase.budgets.maxSteps <= spec.maxSteps) continue;
            const maxSteps = spec.maxSteps;
            addFix(fixes, {
                code: 'budget_conflict',
                phaseId: phase.id,
                title: `Clamp phase "${phase.id}" to the harness cap`,
                description: `${phase.budgets.maxSteps} steps exceed the harness cap of ${maxSteps}; the phase budget is lowered to match.`,
                patches: [{ path: `phases.${phase.id}.budgets.maxSteps`, before: phase.budgets.maxSteps, after: maxSteps }],
                payload: { kind: 'clamp_phase_budget', phaseId: phase.id, maxSteps },
            });
        }

        const total = spec.phases.reduce((sum, phase) => sum + phase.budgets.maxSteps, 0);
        if (spec.maxSteps > 0 && total > spec.maxSteps) {
            addFix(fixes, {
                code: 'budget_conflict',
                phaseId: null,
                title: 'Raise the harness step cap',
                description: `Phase budgets total ${total} steps; the harness cap is raised from ${spec.maxSteps} to ${total}.`,
                patches: [{ path: 'maxSteps', before: spec.maxSteps, after: total }],
                payload: { kind: 'raise_harness_budget', maxSteps: total },
            });
        }
    }

    if (has('missing_phase_reference')) {
        for (const phase of spec.phases) {
            for (const name of unique(phase.requires.filter((required) => !phaseIds.includes(required)))) {
                addFix(fixes, {
                    code: 'missing_phase_reference',
                    phaseId: phase.id,
                    title: `Drop unknown dependency "${name}"`,
                    description: `Phase "${phase.id}" lists a phase the harness does not define; the dependency is removed.`,
                    patches: [
                        {
                            path: `phases.${phase.id}.requires`,
                            before: [...phase.requires],
                            after: phase.requires.filter((required) => required !== name),
                        },
                    ],
                    payload: { kind: 'remove_unknown_phase_reference', target: 'requires', phaseId: phase.id, name },
                });
            }
        }
        for (const name of unique(spec.completion.requirePhases.filter((required) => !phaseIds.includes(required)))) {
            addFix(fixes, {
                code: 'missing_phase_reference',
                phaseId: null,
                title: `Drop unknown completion phase "${name}"`,
                description: 'The completion contract requires a phase the harness does not define; the check is removed.',
                patches: [
                    {
                        path: 'completion.requirePhases',
                        before: [...spec.completion.requirePhases],
                        after: spec.completion.requirePhases.filter((required) => required !== name),
                    },
                ],
                payload: { kind: 'remove_unknown_phase_reference', target: 'completion', phaseId: null, name },
            });
        }
    }

    return fixes;
}

/** Lint issues with no safe automatic patch; the Studio shows them as needing a decision. */
export function unfixableHarnessLintIssues(fixes: readonly HarnessLintFix[], issues: readonly HarnessLintIssue[]): HarnessLintIssue[] {
    const covered = new Set<string>();
    for (const fix of fixes) covered.add(`${fix.code}:${fix.phaseId ?? ''}`);
    return issues.filter((issue) => !covered.has(`${issue.code}:${issue.phaseId ?? ''}`));
}

/** Apply the given suggestions in order. The result is re-parsed, so defaults and removals stay schema-valid. */
export function applyHarnessLintFixes(spec: HarnessSpec, fixes: readonly HarnessLintFix[]): HarnessLintFixResult {
    let next: HarnessSpec = JSON.parse(JSON.stringify(spec)) as HarnessSpec;
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const fix of fixes) {
        const payload = fix.payload;
        if (payload.kind === 'add_completion') {
            const empty =
                next.completion.requirePhases.length === 0 &&
                next.completion.requireOutputs.length === 0 &&
                next.completion.criteria.length === 0 &&
                next.completion.verifyCommand === '';
            if (!empty) {
                skipped.push(fix.id);
                continue;
            }
            next.completion = { ...payload.completion };
            applied.push(fix.id);
            continue;
        }

        if (payload.kind === 'remove_unknown_tool') {
            const target =
                payload.scope === 'harness-allow'
                    ? next.tools.allow
                    : payload.scope === 'harness-deny'
                      ? next.tools.deny
                      : (next.phases.find((phase) => phase.id === payload.phaseId)?.tools[
                            payload.scope === 'phase-allow' ? 'allow' : 'deny'
                        ] ?? null);
            if (!target || !payload.tools.some((tool) => target.includes(tool))) {
                skipped.push(fix.id);
                continue;
            }
            const after = target.filter((tool) => !payload.tools.includes(tool));
            if (payload.scope === 'harness-allow') next.tools.allow = after;
            else if (payload.scope === 'harness-deny') next.tools.deny = after;
            else {
                const phase = next.phases.find((entry) => entry.id === payload.phaseId);
                if (phase) phase.tools[payload.scope === 'phase-allow' ? 'allow' : 'deny'] = after;
            }
            applied.push(fix.id);
            continue;
        }

        if (payload.kind === 'clamp_phase_budget') {
            const phase = next.phases.find((entry) => entry.id === payload.phaseId);
            if (!phase || phase.budgets.maxSteps <= payload.maxSteps) {
                skipped.push(fix.id);
                continue;
            }
            phase.budgets.maxSteps = payload.maxSteps;
            applied.push(fix.id);
            continue;
        }

        if (payload.kind === 'raise_harness_budget') {
            if (next.maxSteps >= payload.maxSteps) {
                skipped.push(fix.id);
                continue;
            }
            next.maxSteps = payload.maxSteps;
            applied.push(fix.id);
            continue;
        }

        if (payload.kind === 'remove_unknown_phase_reference') {
            if (payload.target === 'completion') {
                if (!next.completion.requirePhases.includes(payload.name)) {
                    skipped.push(fix.id);
                    continue;
                }
                next.completion.requirePhases = next.completion.requirePhases.filter((id) => id !== payload.name);
            } else {
                const phase = next.phases.find((entry) => entry.id === payload.phaseId);
                if (!phase || !phase.requires.includes(payload.name)) {
                    skipped.push(fix.id);
                    continue;
                }
                phase.requires = phase.requires.filter((id) => id !== payload.name);
            }
            applied.push(fix.id);
        }
    }

    return { spec: harnessSpecSchema.parse(next), applied, skipped };
}
