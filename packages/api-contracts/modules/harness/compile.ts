import {
    effectiveHarnessTools,
    resolveHarnessCapabilities,
    type HarnessBudgets,
    type HarnessCompletionContract,
    type HarnessOutputContract,
    type HarnessPhase,
    type HarnessResolvedCapabilities,
    type HarnessSpec,
    type HarnessStopCondition,
} from './spec';
import {
    renderHarnessPrompt,
    resolveHarnessVariables,
    type HarnessVariableIssue,
    type HarnessVariableValues,
} from './variables';

export interface HarnessCompileDiagnostic extends HarnessVariableIssue {
    kind: 'missing' | 'invalid' | 'unresolved_placeholder';
    /** The phase whose prompt had the problem, or null for a harness-level variable. */
    phaseId: string | null;
}

export interface HarnessCompletionCheck {
    kind: 'phase' | 'output' | 'criterion' | 'command';
    value: string;
    label: string;
}

export interface CompiledHarnessPhase {
    id: string;
    name: string;
    role: HarnessPhase['role'];
    /** Rendered phase prompt with the output contract, stop conditions and tools appended. */
    systemPrompt: string;
    /** Just the rendered prompt template. */
    prompt: string;
    toolAllowlist: string[];
    toolDenylist: string[];
    budgets: HarnessBudgets;
    outputContract: HarnessOutputContract;
    stopConditions: HarnessStopCondition[];
    triggers: string[];
    requires: string[];
    approval: HarnessPhase['approval'];
    model: HarnessPhase['model'] | null;
}

export interface CompiledHarness {
    ok: boolean;
    specId: string;
    version: string;
    variables: HarnessVariableValues;
    missingVariables: HarnessVariableIssue[];
    invalidVariables: HarnessVariableIssue[];
    diagnostics: HarnessCompileDiagnostic[];
    phases: CompiledHarnessPhase[];
    /** Union of the phases' allowlists. */
    toolAllowlist: string[];
    /** Harness-wide total: phase budgets summed, with `maxSteps` capped by the spec's own cap when set. */
    budgets: HarnessBudgets;
    completionChecks: HarnessCompletionCheck[];
    /** The capabilities the spec asks the run for, normalized. Absent groups stay `null`. */
    capabilities: HarnessResolvedCapabilities;
    systemPrompt: string;
    preview: string;
}

function bullets(items: readonly string[], empty = 'none'): string {
    return items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : `- ${empty}`;
}

function phasePrompt(phase: HarnessPhase, rendered: string, tools: string[]): string {
    const output = phase.outputContract;
    const stopLines = phase.stopConditions.map((condition) =>
        condition.value ? `${condition.kind}: ${condition.value}` : condition.kind,
    );
    return [
        `# ${phase.name} (${phase.id})`,
        `Role: ${phase.role}`,
        '',
        rendered.trim() || '_No prompt provided._',
        '',
        '## Output contract',
        `Format: ${output.format}`,
        `Fields: ${output.fields.length > 0 ? output.fields.join(', ') : 'none'}`,
        ...(output.schema ? [`Schema: ${output.schema}`] : []),
        '',
        '## Stop when',
        bullets(stopLines, 'the phase goal is met'),
        '',
        '## Tools',
        bullets(tools, 'no explicit allowlist (runtime defaults)'),
        '',
        '## Budget',
        `Steps: ${phase.budgets.maxSteps || 'unlimited'} | Minutes: ${phase.budgets.maxMinutes || 'unlimited'} | Tokens: ${
            phase.budgets.maxTokens || 'unlimited'
        } | Cost: ${phase.budgets.maxCostUsd ? `$${phase.budgets.maxCostUsd}` : 'unlimited'}`,
        ...(phase.model
            ? [
                  '',
                  '## Model',
                  [
                      phase.model.provider ? `provider ${phase.model.provider}` : '',
                      phase.model.model ? `model ${phase.model.model}` : '',
                      phase.model.temperature !== undefined ? `temperature ${phase.model.temperature}` : '',
                      phase.model.reasoning ? `reasoning ${phase.model.reasoning}` : '',
                  ]
                      .filter(Boolean)
                      .join(' | '),
              ]
            : []),
    ].join('\n');
}

function completionChecks(completion: HarnessCompletionContract): HarnessCompletionCheck[] {
    const checks: HarnessCompletionCheck[] = [];
    for (const id of completion.requirePhases) checks.push({ kind: 'phase', value: id, label: `Phase "${id}" completed` });
    for (const output of completion.requireOutputs) checks.push({ kind: 'output', value: output, label: `Output "${output}" exists` });
    for (const criterion of completion.criteria) checks.push({ kind: 'criterion', value: criterion, label: criterion });
    if (completion.verifyCommand) {
        checks.push({ kind: 'command', value: completion.verifyCommand, label: `Verify: ${completion.verifyCommand}` });
    }
    return checks;
}

/** The declared run capabilities, in plain lines. Empty when the spec asks for nothing extra. */
function capabilityLines(capabilities: HarnessResolvedCapabilities): string[] {
    const lines: string[] = [];
    if (capabilities.mcp.length > 0) lines.push(`MCP servers: ${capabilities.mcp.join(', ')}`);
    if (capabilities.skills.length > 0) lines.push(`Skills: ${capabilities.skills.join(', ')}`);
    if (capabilities.knowledge) {
        const { sources, query, maxChars } = capabilities.knowledge;
        lines.push(
            `Knowledge: ${query ? `query "${query}"` : 'the task as the query'} from ${
                sources.length > 0 ? sources.join(', ') : 'every visible source'
            }, at most ${maxChars} characters`,
        );
    }
    if (capabilities.subagents) {
        const { enabled, max, roles, budget } = capabilities.subagents;
        const cap = enabled && max > 0 ? `at most ${max}` : 'none';
        lines.push(
            `Sub-agents: ${cap}${roles.length > 0 ? ` (roles: ${roles.join(', ')})` : ''}${
                budget ? `, each ≤ ${budget.maxSteps || 'unlimited'} steps / ${budget.maxMinutes || 'unlimited'} minutes` : ''
            }`,
        );
    }
    if (capabilities.model) {
        const { provider, model, temperature, reasoning } = capabilities.model;
        const parts = [provider ? `provider ${provider}` : '', model ? `model ${model}` : '', temperature !== null ? `temperature ${temperature}` : '', reasoning ? `reasoning ${reasoning}` : ''].filter(Boolean);
        if (parts.length > 0) lines.push(`Model: ${parts.join(', ')}`);
    }
    return lines;
}

function harnessPrompt(spec: HarnessSpec, phases: CompiledHarnessPhase[], checks: HarnessCompletionCheck[]): string {
    const capabilities = capabilityLines(resolveHarnessCapabilities(spec));
    const lines = [
        `# Harness: ${spec.name} (${spec.id} v${spec.version})`,
        spec.description,
        '',
        '## Completion contract',
        bullets(checks.map((check) => check.label)),
        ...(capabilities.length > 0 ? ['', '## Runtime capabilities', bullets(capabilities)] : []),
        '',
    ];
    for (const phase of phases) {
        lines.push(phase.systemPrompt, '');
    }
    return lines.join('\n').trim();
}

function preview(spec: HarnessSpec, phases: CompiledHarnessPhase[], values: HarnessVariableValues): string {
    const lines = [`Harness: ${spec.name} (${spec.id} v${spec.version})`];
    const variables = Object.entries(values);
    lines.push(`Variables: ${variables.length > 0 ? variables.map(([name, value]) => `${name}=${String(value)}`).join(', ') : 'none'}`);
    lines.push('Phases:');
    for (const phase of phases) {
        const tools = phase.toolAllowlist.length > 0 ? phase.toolAllowlist.join(', ') : 'runtime defaults';
        lines.push(
            `- ${phase.id} [${phase.role}] tools: ${tools} | steps: ${phase.budgets.maxSteps || 'unlimited'} | minutes: ${
                phase.budgets.maxMinutes || 'unlimited'
            } | tokens: ${phase.budgets.maxTokens || 'unlimited'}`,
        );
    }
    lines.push(`Completion: ${completionChecks(spec.completion).length} check(s)`);
    const capabilities = capabilityLines(resolveHarnessCapabilities(spec));
    if (capabilities.length > 0) lines.push(...capabilities);
    return lines.join('\n');
}

/** Compile a spec with values: render prompts, validate variables and build the system prompt and preview. */
export function compileHarness(spec: HarnessSpec, provided: Record<string, unknown> = {}): CompiledHarness {
    const resolved = resolveHarnessVariables(spec.variables, provided);
    const diagnostics: HarnessCompileDiagnostic[] = [
        ...resolved.missing.map((issue) => ({ ...issue, kind: 'missing' as const, phaseId: null })),
        ...resolved.invalid.map((issue) => ({ ...issue, kind: 'invalid' as const, phaseId: null })),
    ];

    const phases: CompiledHarnessPhase[] = spec.phases.map((phase) => {
        const rendered = renderHarnessPrompt(phase.prompt, resolved.values);
        for (const name of rendered.missing) {
            diagnostics.push({
                name,
                reason: `placeholder "{{${name}}}" has no declared value`,
                kind: 'unresolved_placeholder',
                phaseId: phase.id,
            });
        }
        const toolAllowlist = effectiveHarnessTools(spec, phase);
        return {
            id: phase.id,
            name: phase.name,
            role: phase.role,
            prompt: rendered.text,
            systemPrompt: phasePrompt(phase, rendered.text, toolAllowlist),
            toolAllowlist,
            toolDenylist: [...new Set([...spec.tools.deny, ...phase.tools.deny])],
            budgets: phase.budgets,
            outputContract: phase.outputContract,
            stopConditions: phase.stopConditions,
            triggers: phase.triggers,
            requires: phase.requires,
            approval: phase.approval,
            model: phase.model ?? null,
        };
    });

    const sum = (field: keyof HarnessBudgets): number => phases.reduce((total, phase) => total + phase.budgets[field], 0);
    const budgets: HarnessBudgets = {
        maxSteps: spec.maxSteps > 0 ? spec.maxSteps : sum('maxSteps'),
        maxMinutes: sum('maxMinutes'),
        maxTokens: sum('maxTokens'),
        maxCostUsd: sum('maxCostUsd'),
    };
    const checks = completionChecks(spec.completion);
    const toolAllowlist = [...new Set(phases.flatMap((phase) => phase.toolAllowlist))];

    return {
        ok: diagnostics.length === 0,
        specId: spec.id,
        version: spec.version,
        variables: resolved.values,
        missingVariables: resolved.missing,
        invalidVariables: resolved.invalid,
        diagnostics,
        phases,
        toolAllowlist,
        budgets,
        completionChecks: checks,
        capabilities: resolveHarnessCapabilities(spec),
        systemPrompt: harnessPrompt(spec, phases, checks),
        preview: preview(spec, phases, resolved.values),
    };
}
