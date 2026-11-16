import { validateHarnessCondition } from './conditions';
import { phaseCapabilityConflicts } from './phase-capabilities';
import { effectiveHarnessTools, HARNESS_REASONING_LEVELS, resolveHarnessCapabilities, type HarnessPhaseRole, type HarnessResolvedCapabilities, type HarnessSpec } from './spec';
import { promptVariableNames, resolveHarnessVariables } from './variables';

export type HarnessLintCode =
    | 'duplicate_phase_id'
    | 'no_phases'
    | 'unreachable_phase'
    | 'missing_phase_reference'
    | 'missing_completion_contract'
    | 'unsafe_tool_grant'
    | 'unknown_tool'
    | 'unknown_mcp_server'
    | 'unknown_skill'
    | 'unknown_knowledge_source'
    | 'unknown_subagent_role'
    | 'invalid_model'
    | 'invalid_subagents'
    | 'missing_prompt'
    | 'budget_conflict'
    | 'unresolved_variable'
    | 'invalid_condition'
    | 'phase_capability_conflict'
    | 'composition_cycle'
    | 'composition_missing_base'
    | 'composition_invalid_base';

export type HarnessLintSeverity = 'error' | 'warning';

export interface HarnessLintIssue {
    code: HarnessLintCode;
    severity: HarnessLintSeverity;
    message: string;
    phaseId: string | null;
}

export interface HarnessLintOptions {
    /** Tools the runtime actually knows; unknown grants are reported when this is supplied. */
    knownTools?: readonly string[];
    /** Roles that must never receive a write tool. */
    readOnlyRoles?: readonly HarnessPhaseRole[];
    /** Tool names that mutate the workspace or the outside world. */
    writeTools?: readonly string[];
    /** MCP server names the runtime can offer; unknown names are reported when this is supplied. */
    knownMcpServers?: readonly string[];
    /** Skill keys that resolve for this project; unknown keys are reported when this is supplied. */
    knownSkills?: readonly string[];
    /** Knowledge source names or ids the project can see. */
    knownKnowledgeSources?: readonly string[];
    /** Agent provider ids the runtime knows; an unknown routed provider is an error. */
    knownProviders?: readonly string[];
    /** Roles a sub-agent may take; unknown roles are reported when this is supplied. */
    knownSubagentRoles?: readonly string[];
    /** Composition problems the caller already detected while resolving an `extends` chain. */
    compositionIssues?: readonly { code: 'composition_cycle' | 'composition_missing_base' | 'composition_invalid_base'; message: string }[];
}

export interface HarnessLintResult {
    ok: boolean;
    issues: HarnessLintIssue[];
    errors: HarnessLintIssue[];
    warnings: HarnessLintIssue[];
    /** The capabilities the spec resolves to, whether or not a runtime was supplied. */
    capabilities: HarnessResolvedCapabilities;
}

const DEFAULT_READ_ONLY_ROLES: readonly HarnessPhaseRole[] = ['reviewer', 'verifier'];
const DEFAULT_WRITE_TOOLS: readonly string[] = ['write', 'edit', 'delete', 'apply_patch', 'shell', 'create_file', 'move_file', 'git_push'];

/** Static checks over a spec. Pure; never runs a phase or a tool. */
export function lintHarness(spec: HarnessSpec, options: HarnessLintOptions = {}): HarnessLintResult {
    const readOnlyRoles = new Set(options.readOnlyRoles ?? DEFAULT_READ_ONLY_ROLES);
    const writeTools = new Set(options.writeTools ?? DEFAULT_WRITE_TOOLS);
    const issues: HarnessLintIssue[] = [];
    const issue = (code: HarnessLintCode, severity: HarnessLintSeverity, message: string, phaseId: string | null = null) =>
        issues.push({ code, severity, message, phaseId });

    for (const compositionIssue of options.compositionIssues ?? []) {
        issue(compositionIssue.code, 'error', compositionIssue.message);
    }

    if (spec.phases.length === 0) issue('no_phases', 'error', 'harness declares no phases');

    const phaseIds = new Map<string, number>();
    for (const phase of spec.phases) {
        phaseIds.set(phase.id, (phaseIds.get(phase.id) ?? 0) + 1);
    }
    for (const [id, count] of phaseIds) {
        if (count > 1) issue('duplicate_phase_id', 'error', `phase id "${id}" is declared ${count} times`, id);
    }

    for (const phase of spec.phases) {
        if (phase.prompt.trim() === '') issue('missing_prompt', 'error', `phase "${phase.id}" has no prompt`, phase.id);

        if (phase.when.trim() !== '') {
            const problem = validateHarnessCondition(phase.when);
            if (problem !== null) issue('invalid_condition', 'error', `phase "${phase.id}" condition "${phase.when}" is invalid: ${problem}`, phase.id);
        }

        for (const required of phase.requires) {
            if (!phaseIds.has(required)) {
                issue('missing_phase_reference', 'error', `phase "${phase.id}" requires unknown phase "${required}"`, phase.id);
            }
        }

        if (readOnlyRoles.has(phase.role)) {
            const unsafe = effectiveHarnessTools(spec, phase).filter((tool) => writeTools.has(tool));
            if (unsafe.length > 0) {
                issue(
                    'unsafe_tool_grant',
                    'error',
                    `read-only role "${phase.role}" may use write tool(s): ${unsafe.join(', ')}`,
                    phase.id,
                );
            }
        }

        if (spec.maxSteps > 0 && phase.budgets.maxSteps > spec.maxSteps) {
            issue(
                'budget_conflict',
                'error',
                `phase budget (${phase.budgets.maxSteps} steps) exceeds the harness cap (${spec.maxSteps})`,
                phase.id,
            );
        }
    }

    if (options.knownTools) {
        const known = new Set(options.knownTools);
        for (const tool of spec.tools.allow) {
            if (!known.has(tool)) issue('unknown_tool', 'error', `harness allowlist grants unknown tool "${tool}"`);
        }
        for (const tool of spec.tools.deny) {
            if (!known.has(tool)) issue('unknown_tool', 'warning', `harness denylist names unknown tool "${tool}"`);
        }
        for (const phase of spec.phases) {
            for (const tool of phase.tools.allow) {
                if (!known.has(tool)) issue('unknown_tool', 'error', `phase "${phase.id}" grants unknown tool "${tool}"`, phase.id);
            }
            for (const tool of phase.tools.deny) {
                if (!known.has(tool)) issue('unknown_tool', 'warning', `phase "${phase.id}" denies unknown tool "${tool}"`, phase.id);
            }
        }
    }

    const capabilities = resolveHarnessCapabilities(spec);
    for (const conflict of phaseCapabilityConflicts(spec)) {
        issue('phase_capability_conflict', 'error', conflict.reason, conflict.phaseId);
    }
    if (options.knownMcpServers) {
        const known = new Set(options.knownMcpServers);
        for (const name of capabilities.mcp) {
            if (!known.has(name)) issue('unknown_mcp_server', 'error', `harness names unknown MCP server "${name}"`);
        }
    }
    if (options.knownSkills) {
        const known = new Set(options.knownSkills);
        for (const key of capabilities.skills) {
            if (!known.has(key)) issue('unknown_skill', 'error', `harness names unknown skill "${key}"`);
        }
    }
    if (capabilities.knowledge && options.knownKnowledgeSources) {
        const known = new Set(options.knownKnowledgeSources);
        for (const source of capabilities.knowledge.sources) {
            if (!known.has(source)) issue('unknown_knowledge_source', 'error', `harness reads unknown knowledge source "${source}"`);
        }
    }
    if (capabilities.subagents) {
        if (capabilities.subagents.max > 50) {
            issue('invalid_subagents', 'error', `sub-agent cap ${capabilities.subagents.max} is above 50`);
        }
        if (!capabilities.subagents.enabled && capabilities.subagents.max > 0) {
            issue('invalid_subagents', 'warning', `sub-agents are disabled, so the cap of ${capabilities.subagents.max} is ignored`);
        }
        if (capabilities.subagents.enabled && capabilities.subagents.max === 0) {
            issue('invalid_subagents', 'warning', 'sub-agents are enabled with a cap of 0: none may be spawned');
        }
        if (options.knownSubagentRoles) {
            const known = new Set(options.knownSubagentRoles);
            for (const role of capabilities.subagents.roles) {
                if (!known.has(role)) issue('unknown_subagent_role', 'warning', `harness names unknown sub-agent role "${role}"`);
            }
        }
    }
    if (capabilities.model) {
        const { provider, temperature, reasoning } = capabilities.model;
        if (provider && options.knownProviders && !options.knownProviders.includes(provider)) {
            issue('invalid_model', 'error', `harness routes to unknown provider "${provider}"`);
        }
        if (temperature !== null && (temperature < 0 || temperature > 2)) {
            issue('invalid_model', 'error', `temperature ${temperature} is outside 0..2`);
        }
        if (reasoning !== null && !HARNESS_REASONING_LEVELS.includes(reasoning)) {
            issue('invalid_model', 'error', `reasoning "${reasoning}" is not one of ${HARNESS_REASONING_LEVELS.join(', ')}`);
        }
    }

    const completion = spec.completion;
    const hasCompletion =
        completion.requirePhases.length > 0 ||
        completion.requireOutputs.length > 0 ||
        completion.criteria.length > 0 ||
        completion.verifyCommand !== '';
    if (!hasCompletion) issue('missing_completion_contract', 'error', 'harness has no completion contract');
    for (const id of completion.requirePhases) {
        if (!phaseIds.has(id)) {
            issue('missing_phase_reference', 'error', `completion requires unknown phase "${id}"`, id);
        }
    }
    if (spec.maxSteps > 0) {
        const total = spec.phases.reduce((sum, phase) => sum + phase.budgets.maxSteps, 0);
        if (total > spec.maxSteps) {
            issue(
                'budget_conflict',
                'warning',
                `phase budgets total ${total} steps, above the harness cap of ${spec.maxSteps}`,
            );
        }
    }

    const reachable = new Set<string>();
    let changed = true;
    while (changed) {
        changed = false;
        for (const phase of spec.phases) {
            if (reachable.has(phase.id)) continue;
            if (phase.requires.every((required) => reachable.has(required) && phaseIds.has(required))) {
                reachable.add(phase.id);
                changed = true;
            }
        }
    }
    for (const phase of spec.phases) {
        if (!reachable.has(phase.id)) {
            issue('unreachable_phase', 'error', `phase "${phase.id}" cannot be reached from an entry phase`, phase.id);
        }
    }

    const seenVariables = new Set<string>();
    for (const variable of spec.variables) {
        if (seenVariables.has(variable.name)) {
            issue('unresolved_variable', 'error', `variable "${variable.name}" is declared more than once`);
        }
        seenVariables.add(variable.name);
        if (variable.type === 'enum' && variable.options.length === 0) {
            issue('unresolved_variable', 'error', `enum variable "${variable.name}" declares no options`);
        }
        if (
            variable.type === 'enum' &&
            typeof variable.default === 'string' &&
            variable.options.length > 0 &&
            !variable.options.includes(variable.default)
        ) {
            issue(
                'unresolved_variable',
                'error',
                `default of variable "${variable.name}" is not one of ${variable.options.join(', ')}`,
            );
        }
        if (variable.required && variable.default === null) {
            issue('unresolved_variable', 'warning', `required variable "${variable.name}" has no default and must be supplied`);
        }
    }

    const declaredDefaults = resolveHarnessVariables(spec.variables, {});
    for (const invalid of declaredDefaults.invalid) {
        issue('unresolved_variable', 'error', `default for "${invalid.name}" is unusable: ${invalid.reason}`);
    }

    for (const phase of spec.phases) {
        for (const name of promptVariableNames(phase.prompt)) {
            if (!seenVariables.has(name)) {
                issue(
                    'unresolved_variable',
                    'error',
                    `prompt of phase "${phase.id}" references undeclared variable "{{${name}}}"`,
                    phase.id,
                );
            }
        }
    }

    const errors = issues.filter((entry) => entry.severity === 'error');
    return { ok: errors.length === 0, issues, errors, warnings: issues.filter((entry) => entry.severity === 'warning'), capabilities };
}
