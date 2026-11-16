import { z } from 'zod';
import { effectiveHarnessTools, resolveHarnessCapabilities, type HarnessSpec } from './spec';

/** Deterministic plain-language explanation of a harness spec: phases, tools, budgets, checks, capabilities and risks. */

export const HARNESS_RISK_KINDS = ['write_tool', 'hook', 'subagent', 'open_approval', 'unbounded_budget', 'broad_capability'] as const;
export type HarnessRiskKind = (typeof HARNESS_RISK_KINDS)[number];

export const harnessRiskSchema = z.object({
    kind: z.enum(HARNESS_RISK_KINDS),
    message: z.string(),
    /** Phase id when the risk belongs to one phase. */
    phaseId: z.string().nullable().default(null),
});
export type HarnessRisk = z.infer<typeof harnessRiskSchema>;

export const harnessExplanationSchema = z.object({
    headline: z.string(),
    paragraphs: z.array(z.string()),
    phases: z.array(z.string()),
    tools: z.array(z.string()),
    budgets: z.array(z.string()),
    checks: z.array(z.string()),
    capabilities: z.array(z.string()),
    risks: z.array(harnessRiskSchema),
});
export type HarnessExplanation = z.infer<typeof harnessExplanationSchema>;

const WRITE_TOOL = /(^|[_:-])(write|edit|delete|remove|apply_patch|patch|commit|push|merge|exec|shell|run_command)([_:-]|$)/i;

const isWriteTool = (tool: string): boolean => tool !== 'read' && WRITE_TOOL.test(tool);

const fmtMinutes = (minutes: number): string => (minutes >= 60 ? `${Math.round((minutes / 60) * 10) / 10} h` : `${Math.round(minutes)} min`);

/** Explain a spec without calling a model. Same spec, same words. */
export function explainHarnessSpec(spec: HarnessSpec): HarnessExplanation {
    const phases = spec.phases;
    const capabilities = resolveHarnessCapabilities(spec);
    const harnessTools = [...new Set(phases.flatMap((phase) => effectiveHarnessTools(spec, phase)))];
    const risks: HarnessRisk[] = [];

    const headline =
        phases.length === 0
            ? `“${spec.name}” has no phases and would refuse every run.`
            : `“${spec.name}” runs ${phases.length} phase(s): ${phases.map((phase) => phase.name).join(' → ')}.`;

    const paragraphs: string[] = [];
    paragraphs.push(
        phases.length === 0
            ? 'There is nothing to execute until at least one phase is defined.'
            : `The run starts with ${phases[0]!.name} (${phases[0]!.role}) and ends with ${phases[phases.length - 1]!.name} (${phases[phases.length - 1]!.role}).`,
    );
    if (spec.completion.requirePhases.length > 0) {
        paragraphs.push(`A job counts as done only after ${spec.completion.requirePhases.join(', ')} have run.`);
    }
    paragraphs.push(
        harnessTools.length === 0
            ? 'No tool allowlist is declared, so the job keeps the runtime’s own tool set.'
            : `Across the harness the phases may use ${harnessTools.length} tool(s): ${harnessTools.join(', ')}.`,
    );

    const phaseLines = phases.map((phase) => {
        const tools = effectiveHarnessTools(spec, phase);
        const conditions = phase.when.trim() ? `runs only when ${phase.when}` : 'always runs';
        const prompt = phase.prompt.trim() ? `${phase.prompt.trim().length} characters of instructions` : 'no prompt';
        const output = phase.outputContract.fields.length > 0 ? `produces ${phase.outputContract.fields.join(', ')}` : `outputs ${phase.outputContract.format}`;
        const budget = phase.budgets.maxSteps > 0 ? `${phase.budgets.maxSteps} steps` : 'the harness default step count';
        return `${phase.name} (${phase.role}): ${conditions}, ${prompt}, ${output}, ${budget}, tools: ${tools.join(', ') || 'runtime default'}.`;
    });

    const budgets: string[] = [];
    if (spec.maxSteps > 0) budgets.push(`Harness step cap: ${spec.maxSteps}.`);
    for (const phase of phases) {
        const parts = [
            phase.budgets.maxSteps > 0 ? `${phase.budgets.maxSteps} steps` : null,
            phase.budgets.maxMinutes > 0 ? fmtMinutes(phase.budgets.maxMinutes) : null,
            phase.budgets.maxTokens > 0 ? `${phase.budgets.maxTokens.toLocaleString()} tokens` : null,
            phase.budgets.maxCostUsd > 0 ? `$${phase.budgets.maxCostUsd}` : null,
        ].filter((part): part is string => part !== null);
        if (parts.length > 0) budgets.push(`${phase.name}: ${parts.join(', ')}.`);
        if (phase.budgets.maxSteps === 0 && phase.budgets.maxTokens === 0 && phase.budgets.maxCostUsd === 0) {
            budgets.push(`${phase.name}: no phase budget.`);
            risks.push({ kind: 'unbounded_budget', message: `Phase "${phase.id}" has no step, token or cost budget.`, phaseId: phase.id });
        }
    }
    if (spec.maxSteps === 0 && phases.length > 0) {
        risks.push({ kind: 'unbounded_budget', message: 'The harness has no step cap.', phaseId: null });
    }

    const checks: string[] = [];
    if (spec.completion.verifyCommand) checks.push(`Verify with \`${spec.completion.verifyCommand}\`.`);
    for (const criterion of spec.completion.criteria) checks.push(`Criterion: ${criterion}.`);
    for (const output of spec.completion.requireOutputs) checks.push(`Required output: ${output}.`);
    for (const phase of phases) {
        if (phase.stopConditions.length === 0) {
            checks.push(`${phase.name} has no explicit stop condition.`);
        } else {
            checks.push(`${phase.name} stops on ${phase.stopConditions.map((condition) => condition.kind).join(', ')}.`);
        }
    }
    if (checks.length === 0) checks.push('No completion checks are declared.');

    const capabilityLines: string[] = [];
    capabilityLines.push(capabilities.mcp.length > 0 ? `MCP servers: ${capabilities.mcp.join(', ')}.` : 'MCP: every enabled server.');
    capabilityLines.push(capabilities.skills.length > 0 ? `Skills: ${capabilities.skills.join(', ')}.` : 'Skills: every effective project skill.');
    capabilityLines.push(
        capabilities.knowledge
            ? `Knowledge: ${capabilities.knowledge.sources.join(', ') || 'all sources'}, ${capabilities.knowledge.maxChars} characters.`
            : 'Knowledge: none requested.',
    );
    capabilityLines.push(
        capabilities.subagents
            ? capabilities.subagents.enabled
                ? `Sub-agents: up to ${capabilities.subagents.max}.`
                : 'Sub-agents: disabled.'
            : 'Sub-agents: runtime default.',
    );
    capabilityLines.push(capabilities.model?.model ? `Model: ${capabilities.model.provider ? `${capabilities.model.provider}/` : ''}${capabilities.model.model}.` : 'Model: job default.');

    if (phases.length > 0) {
        if (capabilities.mcp.length === 0) risks.push({ kind: 'broad_capability', message: 'No MCP allowlist: every enabled server is available.', phaseId: null });
        if (capabilities.skills.length === 0) risks.push({ kind: 'broad_capability', message: 'No skill allowlist: every effective project skill is injected.', phaseId: null });
        if (capabilities.subagents?.enabled && capabilities.subagents.max === 0) {
            risks.push({ kind: 'subagent', message: 'Sub-agents are enabled without a cap.', phaseId: null });
        }
    }
    for (const phase of phases) {
        const tools = effectiveHarnessTools(spec, phase);
        const writeTools = tools.filter(isWriteTool);
        if (writeTools.length > 0 && phase.approval === 'none') {
            risks.push({
                kind: 'open_approval',
                message: `Phase "${phase.id}" may run ${writeTools.join(', ')} without approval.`,
                phaseId: phase.id,
            });
        } else if (writeTools.length > 0) {
            risks.push({ kind: 'write_tool', message: `Phase "${phase.id}" can change files with ${writeTools.join(', ')}.`, phaseId: phase.id });
        }
        for (const hook of phase.hooks) {
            if (hook.enabled) risks.push({ kind: 'hook', message: `A hook runs \`${hook.command}\` around ${hook.tools.join(', ') || 'every tool'}.`, phaseId: phase.id });
        }
    }
    for (const hook of spec.hooks) {
        if (hook.enabled) risks.push({ kind: 'hook', message: `A harness hook runs \`${hook.command}\`.`, phaseId: null });
    }

    const toolLines = [
        `Harness allow: ${spec.tools.allow.join(', ') || 'runtime default'}.`,
        `Harness deny: ${spec.tools.deny.join(', ') || 'nothing'}.`,
        `Approval rules: ${spec.tools.approval.map((rule) => `${rule.tool}=${rule.mode}`).join(', ') || 'none'}.`,
    ];

    return { headline, paragraphs, phases: phaseLines, tools: toolLines, budgets, checks, capabilities: capabilityLines, risks };
}
