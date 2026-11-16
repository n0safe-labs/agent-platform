import { resolveHarnessCapabilities, type HarnessKnowledge, type HarnessPhase, type HarnessResolvedCapabilities, type HarnessSpec } from './spec';

/**
 * Per-phase capabilities: a phase may narrow the harness-level MCP servers, skills and knowledge.
 * Widening is impossible by construction: a phase that names a server or skill the harness level did not grant is a
 * conflict the executor refuses before the job starts.
 */

export interface HarnessPhaseCapabilityPlan {
    phaseId: string;
    mcp: string[];
    skills: string[];
    knowledge: HarnessKnowledge | null;
}

export interface HarnessPhaseCapabilityConflict {
    phaseId: string;
    kind: 'mcp' | 'skill';
    name: string;
    reason: string;
}

/** The harness level with the phase's narrowing applied. */
export function resolvePhaseCapabilities(spec: HarnessSpec, phase: HarnessPhase): HarnessPhaseCapabilityPlan {
    const base = resolveHarnessCapabilities(spec);
    const phaseMcp = phase.capabilities?.mcp ?? [];
    const phaseSkills = phase.capabilities?.skills ?? [];
    // Empty means "inherit": a phase only narrows when it names something.
    const mcp = phaseMcp.length > 0 ? base.mcp.filter((name) => phaseMcp.includes(name)) : base.mcp;
    const skills = phaseSkills.length > 0 ? base.skills.filter((key) => phaseSkills.includes(key)) : base.skills;
    const phaseKnowledge = phase.capabilities?.knowledge;
    const knowledge: HarnessKnowledge | null = base.knowledge || phaseKnowledge
        ? {
              sources: unique([...(base.knowledge?.sources ?? []), ...(phaseKnowledge?.sources ?? [])]),
              query: phaseKnowledge?.query ?? base.knowledge?.query ?? '',
              maxChars: phaseKnowledge?.maxChars ?? base.knowledge?.maxChars ?? 12_000,
          }
        : null;
    return { phaseId: phase.id, mcp, skills, knowledge };
}

/**
 * Names a phase declared but the harness level does not grant. The runtime wires MCP servers and skills once per run,
 * so a phase cannot add one; the executor refuses with these reasons rather than silently ignoring the request.
 */
export function phaseCapabilityConflicts(spec: HarnessSpec): HarnessPhaseCapabilityConflict[] {
    const base = resolveHarnessCapabilities(spec);
    const conflicts: HarnessPhaseCapabilityConflict[] = [];
    for (const phase of spec.phases) {
        const mcp = phase.capabilities?.mcp ?? [];
        const skills = phase.capabilities?.skills ?? [];
        if (base.mcp.length > 0) {
            for (const name of mcp) {
                if (!base.mcp.includes(name)) {
                    conflicts.push({
                        phaseId: phase.id,
                        kind: 'mcp',
                        name,
                        reason: `phase "${phase.id}" asks for MCP server "${name}", which the harness level does not grant`,
                    });
                }
            }
        }
        if (base.skills.length > 0) {
            for (const key of skills) {
                if (!base.skills.includes(key)) {
                    conflicts.push({
                        phaseId: phase.id,
                        kind: 'skill',
                        name: key,
                        reason: `phase "${phase.id}" asks for skill "${key}", which the harness level does not grant`,
                    });
                }
            }
        }
    }
    return conflicts;
}

/** Every phase's plan, keyed by id, for the profile and the worker env. */
export function planPhaseCapabilities(spec: HarnessSpec): Record<string, Omit<HarnessPhaseCapabilityPlan, 'phaseId'>> {
    return Object.fromEntries(
        spec.phases.map((phase) => {
            const plan = resolvePhaseCapabilities(spec, phase);
            return [phase.id, { mcp: plan.mcp, skills: plan.skills, knowledge: plan.knowledge }];
        }),
    );
}

/** The profile-facing subset: the same shape as the harness capabilities, so callers can reuse their rendering. */
export function phaseCapabilitiesAsResolved(spec: HarnessSpec, phase: HarnessPhase): Pick<HarnessResolvedCapabilities, 'mcp' | 'skills' | 'knowledge'> {
    const plan = resolvePhaseCapabilities(spec, phase);
    return { mcp: plan.mcp, skills: plan.skills, knowledge: plan.knowledge };
}

function unique(values: readonly string[]): string[] {
    return [...new Set(values)];
}
