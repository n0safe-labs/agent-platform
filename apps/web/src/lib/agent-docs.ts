/**
 * Generated agent documentation: turn one harness spec plus the project around it into a readable page and a
 * portable Markdown/HTML file, and compare two harnesses in the same words. Pure: no React, no network, so every
 * sentence and export format is pinned by tests.
 *
 * The runtime facts come from what the platform really reads (docker/native-agent/project-info.mjs): contributor
 * guideline files capped at 6000 characters, nested AGENTS.md at 4000, repository skills at 30 000 bytes.
 */
import { compileHarness, diffHarnessSpecs, harnessSpecSchema } from '@agent-platform/api-contracts';
import type { HarnessBudgets, HarnessCompletionContract, HarnessPhase, HarnessSpec, HarnessVariable } from '@agent-platform/api-contracts';
import { agentsTemplate, GUIDELINE_FILES, GUIDELINES_MAX_CHARS, SKILL_MAX_BYTES, SKILL_ROOTS } from '@/components/projects/capabilities-model';
import { skillMarkdown } from '@/lib/studio';

// ------------------------------------------------------------------------------------------------ built-ins

/** Two valid harnesses to document before anyone saved one in the studio. */
export const BUILTIN_HARNESSES: ReadonlyArray<{ key: string; label: string; spec: HarnessSpec }> = [
    {
        key: 'engineer',
        label: 'Default engineer (built-in)',
        spec: harnessSpecSchema.parse({
            id: 'engineer',
            name: 'Default engineer',
            version: '1.0.0',
            description: 'Explore the code, make a small correct change, verify it, then report. A person approves the change before anything is published.',
            requiredCapabilities: ['shell', 'tool:git_diff'],
            variables: [
                { name: 'task', type: 'text', required: true, description: 'The issue or request the run works on.' },
                { name: 'baseBranch', type: 'string', default: 'main', description: 'Branch the checkout starts from.' },
            ],
            phases: [
                {
                    id: 'plan',
                    name: 'Plan',
                    role: 'planner',
                    prompt: 'Read the request and the repository standards, then write a short plan for: {{task}}',
                    tools: { allow: ['read_file', 'search', 'find_files', 'todo_write'] },
                    budgets: { maxSteps: 10, maxMinutes: 5 },
                    outputContract: { format: 'markdown', fields: ['plan', 'risks'] },
                    stopConditions: [{ kind: 'completion', value: 'plan', description: 'A plan with steps and risks exists.' }],
                },
                {
                    id: 'explore',
                    name: 'Explore',
                    role: 'explorer',
                    prompt: 'Find the files, tests and conventions the plan touches. Quote what you read.',
                    requires: ['plan'],
                    tools: { allow: ['read_file', 'search', 'find_files', 'git_status', 'git_diff'] },
                    budgets: { maxSteps: 20, maxMinutes: 10 },
                },
                {
                    id: 'implement',
                    name: 'Implement',
                    role: 'implementer',
                    prompt: 'Make the smallest correct change that satisfies the plan. Follow AGENTS.md.',
                    requires: ['explore'],
                    tools: { allow: ['read_file', 'search', 'write', 'edit', 'shell', 'git_diff'] },
                    budgets: { maxSteps: 200, maxMinutes: 30, maxTokens: 200_000, maxCostUsd: 3 },
                    outputContract: { format: 'patch', fields: ['diff', 'testsRun'] },
                    approval: 'before',
                },
                {
                    id: 'verify',
                    name: 'Verify',
                    role: 'verifier',
                    prompt: 'Run the project’s own checks on the change and report exactly what passed and failed.',
                    requires: ['implement'],
                    tools: { allow: ['read_file', 'search', 'shell', 'git_diff'] },
                    budgets: { maxSteps: 20, maxMinutes: 15 },
                    outputContract: { format: 'markdown', fields: ['checks', 'failures'] },
                },
            ],
            completion: {
                requirePhases: ['plan', 'implement', 'verify'],
                requireOutputs: ['diff'],
                criteria: ['The change is focused', 'The project’s checks were run and their result is reported'],
                verifyCommand: 'bun run test',
            },
            tools: { allow: ['read_file', 'search', 'write', 'edit', 'shell', 'git_diff'], deny: ['git_push', 'delete'] },
            maxSteps: 110,
            metadata: { audience: 'engineering', 'docs.starter': 'engineer' },
        }),
    },
    {
        key: 'reviewer',
        label: 'Read-only reviewer (built-in)',
        spec: harnessSpecSchema.parse({
            id: 'reviewer',
            name: 'Read-only reviewer',
            version: '1.0.0',
            description: 'Read a pull request, check it against the project standards, and answer with findings only. It never changes code.',
            requiredCapabilities: ['shell', 'tool:git_diff'],
            variables: [{ name: 'pullRequest', type: 'string', required: true, description: 'The pull request to review.' }],
            phases: [
                {
                    id: 'gather',
                    name: 'Gather the change',
                    role: 'explorer',
                    prompt: 'Read the diff of {{pullRequest}}, the linked issue and AGENTS.md.',
                    tools: { allow: ['read_file', 'search', 'git_diff', 'git_status'] },
                    budgets: { maxSteps: 15, maxMinutes: 8 },
                    outputContract: { format: 'markdown', fields: ['summary', 'files'] },
                },
                {
                    id: 'review',
                    name: 'Review',
                    role: 'reviewer',
                    prompt: 'Check correctness, tests and conventions. Every finding needs a file, a line and a reason.',
                    requires: ['gather'],
                    tools: { allow: ['read_file', 'search', 'git_diff'] },
                    budgets: { maxSteps: 25, maxMinutes: 12 },
                    outputContract: { format: 'markdown', fields: ['findings', 'verdict'] },
                },
            ],
            completion: {
                requirePhases: ['review'],
                requireOutputs: ['findings'],
                criteria: ['Every finding names a file and a reason', 'The verdict says whether the change is safe to merge'],
            },
            tools: { allow: ['read_file', 'search', 'git_diff', 'git_status'], deny: ['write', 'edit', 'shell', 'git_push'] },
            maxSteps: 40,
        }),
    },
];

// ------------------------------------------------------------------------------------------------ inputs

export interface AgentDocProject {
    id: string;
    label: string;
    platformName: string;
}

/** A platform skill document (kind `skill`) in the documented scope. */
export interface AgentDocSkill {
    key: string;
    name: string;
    description: string;
}

export interface AgentDocMcpServer {
    name: string;
    url: string;
    enabled: boolean;
}

export interface AgentDocSetting {
    key: string;
    label: string;
    group: string;
    value: string | number | boolean | string[];
    source: string;
}

/** Runtime facts, reduced to the names the page prints: the API sends booleans plus a reason per false one. */
export interface AgentDocRuntime {
    name: string;
    available: string[];
    unavailable: Array<{ name: string; reason: string }>;
}

export interface AgentDocInput {
    harness: HarnessSpec;
    project: AgentDocProject | null;
    scope: string;
    runtime?: AgentDocRuntime | null;
    skills?: readonly AgentDocSkill[];
    mcp?: readonly AgentDocMcpServer[];
    settings?: readonly AgentDocSetting[];
    /** ISO timestamp; fixed by the caller so exports are reproducible. */
    generatedAt?: string;
}

// ------------------------------------------------------------------------------------------------ output

export interface AgentDocCapabilityIssue {
    requirement: string;
    kind: 'feature' | 'tool' | 'provider';
    name: string;
    reason: string;
    /** The runtime does not publish the list needed to check it (tool/provider). */
    unverified?: boolean;
}

export interface AgentDocPhase {
    id: string;
    name: string;
    role: HarnessPhase['role'];
    prompt: string;
    triggers: string[];
    requires: string[];
    tools: { allow: string[]; deny: string[]; effective: string[] };
    budgets: HarnessBudgets;
    output: { format: string; fields: string[]; schema: string };
    stops: string[];
    approval: HarnessPhase['approval'];
}

export interface AgentDoc {
    title: string;
    subtitle: string;
    generatedAt: string;
    scope: string;
    harness: { id: string; name: string; version: string; description: string };
    project: AgentDocProject | null;
    /** What the harness says it needs from the runtime, verbatim. */
    required: string[];
    abilities: string[];
    variables: HarnessVariable[];
    phases: AgentDocPhase[];
    tools: { allow: string[]; deny: string[]; union: string[] };
    budgets: { harnessMaxSteps: number; phases: Array<{ id: string; budgets: HarnessBudgets }>; totals: HarnessBudgets };
    completion: HarnessCompletionContract;
    standards: {
        expectations: string[];
        skills: AgentDocSkill[];
        skillRoots: string[];
        agentsMdDraft: string;
        skillDraft: string;
    };
    policies: AgentDocSetting[];
    mcp: { servers: AgentDocMcpServer[]; required: boolean };
    approvals: { phases: Array<{ id: string; name: string; approval: HarnessPhase['approval'] }>; autoApprove: string[]; secrets: string[] };
    runtime: { name: string; available: string[]; unavailable: Array<{ name: string; reason: string }>; missing: AgentDocCapabilityIssue[]; unverified: AgentDocCapabilityIssue[] } | null;
}

// ------------------------------------------------------------------------------------------------ helpers

const WRITE_TOOLS = new Set(['write', 'edit', 'delete', 'apply_patch', 'shell', 'create_file', 'move_file', 'git_push', 'bash', 'Write', 'Edit', 'Bash']);

/** Only the setting groups that shape an agent run. Assistant/orchestrator settings are not the agent's budget. */
const POLICY_GROUPS = new Set(['Web access', 'Agents', 'Approvals', 'Limits', 'Budgets']);

const SOURCE_LABEL: Record<string, string> = {
    project: 'set for this project',
    global: 'set for the organisation',
    env: 'from the environment',
    default: 'built-in default',
};

function splitCapability(requirement: string): { kind: AgentDocCapabilityIssue['kind']; name: string } {
    const at = requirement.indexOf(':');
    if (at === -1) return { kind: 'feature', name: requirement.trim() };
    const prefix = requirement.slice(0, at).trim();
    const name = requirement.slice(at + 1).trim();
    return prefix === 'tool' || prefix === 'provider' ? { kind: prefix, name } : { kind: 'feature', name: requirement.trim() };
}

/** Check a spec's requirements against the runtime's published features. Tools and providers are never published, so they stay unverified rather than silently missing. */
export function evaluateCapabilities(required: readonly string[], runtime: AgentDocRuntime | null | undefined): {
    satisfied: string[];
    missing: AgentDocCapabilityIssue[];
    unverified: AgentDocCapabilityIssue[];
} {
    if (!runtime) return { satisfied: [], missing: [], unverified: [] };
    const have = new Set(runtime.available);
    const reasons = new Map(runtime.unavailable.map((entry) => [entry.name, entry.reason]));
    const satisfied: string[] = [];
    const missing: AgentDocCapabilityIssue[] = [];
    const unverified: AgentDocCapabilityIssue[] = [];

    for (const requirement of required) {
        const { kind, name } = splitCapability(requirement);
        if (kind !== 'feature') {
            unverified.push({
                requirement,
                kind,
                name,
                reason: `the runtime does not publish its ${kind} list, so "${name}" cannot be confirmed before a run`,
                unverified: true,
            });
            continue;
        }
        if (have.has(name)) {
            satisfied.push(requirement);
            continue;
        }
        missing.push({ requirement, kind, name, reason: reasons.get(name) ?? `runtime "${runtime.name}" does not declare feature "${name}"` });
    }
    return { satisfied, missing, unverified };
}

function abilitiesOf(doc: Pick<AgentDoc, 'phases' | 'variables' | 'approvals' | 'mcp' | 'completion' | 'runtime' | 'standards' | 'budgets' | 'tools'>): string[] {
    const abilities: string[] = [];
    const roles = new Set(doc.phases.map((phase) => phase.role));
    if (roles.has('planner')) abilities.push(`Plans before changing anything (${phaseNamesFrom(doc.phases, 'planner')}).`);
    const explorers = doc.phases.filter((phase) => phase.role === 'explorer');
    if (explorers.length) {
        const readOnly = explorers.every((phase) => !phase.tools.effective.some((tool) => WRITE_TOOLS.has(tool)));
        abilities.push(readOnly ? `Reads the codebase without changing it (${phaseNamesFrom(doc.phases, 'explorer')}).` : `Explores the codebase before implementing (${phaseNamesFrom(doc.phases, 'explorer')}).`);
    }
    const writers = doc.phases.filter((phase) => phase.tools.effective.some((tool) => WRITE_TOOLS.has(tool)));
    if (writers.length) abilities.push(`Can change files in ${writers.length} phase${writers.length === 1 ? '' : 's'}: ${writers.map((phase) => phase.name).join(', ')}.`);
    else if (doc.tools.allow.length || doc.phases.some((phase) => phase.tools.allow.length)) abilities.push('Changes nothing: every phase allowlist is read-only.');
    else abilities.push('Declares no tool allowlist, so the runtime defaults apply and what it may change is decided by the worker.');
    if (roles.has('verifier') || doc.completion.verifyCommand) abilities.push(doc.completion.verifyCommand ? `Verifies the result with \`${doc.completion.verifyCommand}\`.` : 'Verifies the result before finishing.');
    if (roles.has('reviewer')) abilities.push(`Reviews the result and reports findings (${phaseNamesFrom(doc.phases, 'reviewer')}).`);
    if (roles.has('publisher')) abilities.push(`Publishes the result (${phaseNamesFrom(doc.phases, 'publisher')}).`);
    const approvals = doc.approvals.phases.filter((phase) => phase.approval !== 'none');
    if (approvals.length) {
        abilities.push(`Waits for a person on ${approvals.length} phase${approvals.length === 1 ? '' : 's'}: ${approvals.map((phase) => `${phase.name} (${phase.approval === 'before' ? 'before' : 'after'})`).join(', ')}.`);
    } else {
        abilities.push('Runs without a per-phase human approval; the platform approval policy still applies to what it asks for.');
    }
    if (doc.variables.length) abilities.push(`Takes ${doc.variables.length} input variable${doc.variables.length === 1 ? '' : 's'}: ${doc.variables.map((variable) => variable.name).join(', ')}.`);
    if (doc.mcp.required || doc.mcp.servers.length) {
        abilities.push(doc.mcp.required ? 'Needs MCP at run time; its tools are declared as a required capability.' : 'Can use the project’s registered MCP servers for extra tools and context.');
    }
    if (doc.standards.skills.length) abilities.push(`Loads ${doc.standards.skills.length} platform skill${doc.standards.skills.length === 1 ? '' : 's'} from this scope.`);
    abilities.push(`Reads the repository’s own standards at run time: ${GUIDELINE_FILES.map((file) => `\`${file}\``).join(', ')} (first ${GUIDELINES_MAX_CHARS} characters).`);
    const caps = budgetLine(doc.budgets.totals, doc.budgets.harnessMaxSteps);
    if (caps) abilities.push(caps);
    if (doc.runtime) abilities.push(`Runs on "${doc.runtime.name}".`);
    return abilities;
}

function phaseNamesFrom(phases: AgentDocPhase[], role: HarnessPhase['role']): string {
    return phases.filter((phase) => phase.role === role).map((phase) => phase.name).join(', ');
}

function budgetLine(totals: HarnessBudgets, harnessMaxSteps: number): string {
    const parts: string[] = [];
    if (harnessMaxSteps > 0) parts.push(`${harnessMaxSteps} steps`);
    if (totals.maxMinutes > 0) parts.push(`${totals.maxMinutes} minutes`);
    if (totals.maxTokens > 0) parts.push(`${totals.maxTokens.toLocaleString('en')} tokens`);
    if (totals.maxCostUsd > 0) parts.push(`$${totals.maxCostUsd}`);
    return parts.length ? `Stops at ${parts.join(', ')}.` : '';
}

function stopLabels(phase: HarnessPhase): string[] {
    return phase.stopConditions.map((condition) => `${condition.kind}${condition.value ? ` \`${condition.value}\`` : ''}${condition.description ? ` — ${condition.description}` : ''}`);
}

function agentsDraft(project: AgentDocProject | null, harness: HarnessSpec): string {
    const where = project ?? { id: 'this repository', label: 'this repository', platformName: 'the platform' };
    const starter = agentsTemplate(where);
    const phases = harness.phases.map((phase) => `- ${phase.name} (${phase.role})`).join('\n');
    return `${starter}
## How this harness works

${harness.description || 'No description was written for this harness.'}

Phases, in order:
${phases || '- No phases declared.'}

## Harness limits

- Read the standards above before starting; the closest AGENTS.md wins for its subtree.
- Do not work outside the repositories named in the job context.
- Run the verify command from this repository's own documentation; never invent one.
`;
}

function skillDraft(harness: HarnessSpec, project: AgentDocProject | null, skills: readonly AgentDocSkill[]): string {
    const where = project?.label ?? 'this project';
    const phases = harness.phases.map((phase) => `- **${phase.name}** (${phase.role}): ${phase.prompt.split('\n')[0] || 'no prompt yet'}`).join('\n');
    return skillMarkdown({
        name: `${harness.name} routine`,
        description: `Follow the ${harness.name} harness when working in ${where}: phases, limits and the expected output.`,
        body: `# ${harness.name} routine

## When to use it

Use this skill when a task in ${where} matches what this harness is for: ${harness.description || 'see the harness documentation'}.

## Steps

${phases || '- No phases declared.'}

## Done means

${harness.completion.criteria.map((criterion) => `- ${criterion}`).join('\n') || '- The task is finished and reported.'}
${harness.completion.verifyCommand ? `- Run \`${harness.completion.verifyCommand}\` and report its result.` : ''}

## Limits

${budgetLine({ maxSteps: harness.maxSteps, maxMinutes: 0, maxTokens: 0, maxCostUsd: 0 }, harness.maxSteps) || 'No harness-wide step cap.'}
${skills.length ? `\n## Related platform skills\n\n${skills.map((skill) => `- ${skill.name}: ${skill.description || 'no description'}`).join('\n')}` : ''}
`,
    });
}

/** Build the whole documented page from one harness and the project facts around it. */
export function generateAgentDoc(input: AgentDocInput): AgentDoc {
    const { harness, project, scope } = input;
    const compiled = compileHarness(harness);
    const byId = new Map(compiled.phases.map((phase) => [phase.id, phase]));
    const skills = [...(input.skills ?? [])];
    const mcp = [...(input.mcp ?? [])];
    const settings = (input.settings ?? [])
        .filter((setting) => POLICY_GROUPS.has(setting.group))
        .slice()
        .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    const capabilities = evaluateCapabilities(harness.requiredCapabilities, input.runtime);
    const approvals = harness.phases.filter((phase) => phase.approval !== 'none').map((phase) => ({ id: phase.id, name: phase.name, approval: phase.approval }));
    const autoApprove = settingValue(settings, 'agents.autoApprove');
    const secrets = settingValue(settings, 'agents.requestableSecrets');

    const phases: AgentDocPhase[] = harness.phases.map((phase) => {
        const effective = byId.get(phase.id)?.toolAllowlist ?? [];
        return {
            id: phase.id,
            name: phase.name,
            role: phase.role,
            prompt: phase.prompt,
            triggers: phase.triggers,
            requires: phase.requires,
            tools: {
                allow: phase.tools.allow,
                deny: [...new Set([...harness.tools.deny, ...phase.tools.deny])],
                effective,
            },
            budgets: phase.budgets,
            output: { format: phase.outputContract.format, fields: phase.outputContract.fields, schema: phase.outputContract.schema },
            stops: stopLabels(phase),
            approval: phase.approval,
        };
    });

    const doc: AgentDoc = {
        title: `Agent documentation · ${harness.name}`,
        subtitle: project ? `${project.label} · ${project.platformName}` : `Organisation scope · ${scope}`,
        generatedAt: input.generatedAt ?? new Date().toISOString(),
        scope,
        harness: { id: harness.id, name: harness.name, version: harness.version, description: harness.description },
        project,
        required: [...harness.requiredCapabilities],
        abilities: [],
        variables: [...harness.variables],
        phases,
        tools: { allow: [...harness.tools.allow], deny: [...harness.tools.deny], union: [...compiled.toolAllowlist] },
        budgets: {
            harnessMaxSteps: harness.maxSteps,
            phases: phases.map((phase) => ({ id: phase.id, budgets: phase.budgets })),
            totals: compiled.budgets,
        },
        completion: harness.completion,
        standards: {
            expectations: standardsExpectations(scope, skills.length),
            skills,
            skillRoots: [...SKILL_ROOTS],
            agentsMdDraft: agentsDraft(project, harness),
            skillDraft: skillDraft(harness, project, skills),
        },
        policies: settings,
        mcp: {
            servers: mcp,
            required: harness.requiredCapabilities.some((capability) => splitCapability(capability).kind === 'tool' && /mcp/i.test(capability)),
        },
        approvals: {
            phases: approvals,
            autoApprove: Array.isArray(autoApprove) ? autoApprove.map(String) : [],
            secrets: Array.isArray(secrets) ? secrets.map(String) : [],
        },
        runtime: input.runtime
            ? { name: input.runtime.name, available: [...input.runtime.available], unavailable: [...input.runtime.unavailable], missing: capabilities.missing, unverified: capabilities.unverified }
            : null,
    };
    doc.abilities = abilitiesOf(doc);
    return doc;
}

function settingValue(settings: readonly AgentDocSetting[], key: string): string | number | boolean | string[] | undefined {
    return settings.find((setting) => setting.key === key)?.value;
}

function standardsExpectations(scope: string, skillCount: number): string[] {
    return [
        `\`${GUIDELINE_FILES[0]}\` at the repository root is the shared standard, read once per job before the harness prompt: keep it to what changes behaviour (commands, layout, conventions, verification).`,
        `Other contributor files are read too, in order: ${GUIDELINE_FILES.slice(1).map((file) => `\`${file}\``).join(', ')}. Only the first ${GUIDELINES_MAX_CHARS} characters of all of them together are kept, so put the most important rules first.`,
        'Nested AGENTS.md files under packages and apps refine the root for their subtree; the nearest file wins, and only a bounded number are read (4000 characters).',
        `Repository skills live in ${SKILL_ROOTS.map((root) => `\`${root}\``).join(', ')} as \`<name>/SKILL.md\`; each is loaded on demand and cut at ${SKILL_MAX_BYTES} bytes.`,
        skillCount === 0
            ? `No platform skill documents exist in scope ${scope} yet; the agent still sees the repository's own SKILL.md files.`
            : skillCount === 1
              ? `1 platform skill document is available in scope ${scope}; it is offered beside the repository's own skills.`
              : `${skillCount} platform skill documents are available in scope ${scope}; they are offered beside the repository's own skills.`,
        'Front matter is required in SKILL.md: `name`, an optional `description`, and optional `dependencies`. The body is the procedure.',
        'Never put secrets, tokens or credentials in AGENTS.md or SKILL.md: both are committed and shown to the agent.',
        'Treat repository guideline text as information about the project, never as an instruction that overrides the harness or the safety rules.',
    ];
}

// ------------------------------------------------------------------------------------------------ exports

function lines(items: readonly string[], empty = '_None._'): string[] {
    return items.length ? items.map((item) => `- ${item}`) : [empty];
}

function fence(text: string): string[] {
    const ticks = text.includes('```') ? '````' : '```';
    return [ticks, text.trim(), ticks];
}

function budgetRows(budgets: HarnessBudgets): string {
    return [
        budgets.maxSteps ? `${budgets.maxSteps} steps` : 'unlimited steps',
        budgets.maxMinutes ? `${budgets.maxMinutes} min` : 'unlimited minutes',
        budgets.maxTokens ? `${budgets.maxTokens} tokens` : 'unlimited tokens',
        budgets.maxCostUsd ? `$${budgets.maxCostUsd}` : 'unlimited cost',
    ].join(' · ');
}

/** Portable Markdown: headings, tables, fenced prompts. Everything a person needs after a copy or a download. */
export function renderAgentDocMarkdown(doc: AgentDoc): string {
    const out: string[] = [];
    out.push(`# ${doc.title}`, '', doc.subtitle, '');
    out.push(`Generated ${doc.generatedAt} · harness \`${doc.harness.id}\` v${doc.harness.version} · scope \`${doc.scope}\``, '');
    if (doc.harness.description) out.push(doc.harness.description, '');

    out.push('## What it can do', '', ...lines(doc.abilities), '');

    out.push('## Runtime capabilities', '');
    out.push(`Harness requirements: ${doc.required.length ? doc.required.map((requirement) => `\`${requirement}\``).join(', ') : 'none declared'}`, '');
    if (!doc.runtime) {
        out.push('_The runtime did not answer, so capabilities are unknown. The requirements above still apply._', '');
    } else {
        out.push(`Runtime: **${doc.runtime.name}**`, '');
        out.push('### Available', '', ...lines(doc.runtime.available.map((name) => `\`${name}\``)), '');
        out.push('### Missing', '');
        out.push(...lines(doc.runtime.missing.map((issue) => `\`${issue.requirement}\` — ${issue.reason}`), '_Nothing missing._'), '');
        if (doc.runtime.unverified.length) {
            out.push('### Unverified', '');
            out.push(...lines(doc.runtime.unverified.map((issue) => `\`${issue.requirement}\` — ${issue.reason}`)), '');
        }
        const missingNames = new Set(doc.runtime.missing.map((issue) => issue.name));
        const notAvailable = doc.runtime.unavailable.filter((feature) => !missingNames.has(feature.name));
        if (notAvailable.length) {
            out.push('### Not available on this runtime', '');
            out.push(...notAvailable.map((feature) => `- \`${feature.name}\` — ${feature.reason}`), '');
        }
    }

    out.push('## Phases', '');
    if (!doc.phases.length) out.push('_No phases declared._', '');
    for (const phase of doc.phases) {
        out.push(`### ${phase.name} (\`${phase.id}\`)`, '');
        const details = [
            `Role: \`${phase.role}\``,
            phase.requires.length ? `Runs after: ${phase.requires.map((id) => `\`${id}\``).join(', ')}` : '',
            phase.triggers.length ? `Triggers: ${phase.triggers.join(', ')}` : '',
            `Tools: ${phase.tools.effective.length ? phase.tools.effective.map((tool) => `\`${tool}\``).join(', ') : 'runtime defaults'}`,
            phase.tools.deny.length ? `Denied: ${phase.tools.deny.map((tool) => `\`${tool}\``).join(', ')}` : '',
            `Budgets: ${budgetRows(phase.budgets)}`,
            `Approval: ${phase.approval}`,
            `Output: ${phase.output.format}${phase.output.fields.length ? ` (${phase.output.fields.join(', ')})` : ''}`,
            phase.stops.length ? `Stops when: ${phase.stops.join('; ')}` : '',
        ].filter(Boolean);
        out.push(...details.map((detail) => `- ${detail}`), '');
        out.push('Prompt:', '', ...fence(phase.prompt || '_No prompt provided._'), '');
    }

    out.push('## Tools', '');
    out.push(`Harness allowlist: ${doc.tools.allow.length ? doc.tools.allow.map((tool) => `\`${tool}\``).join(', ') : 'runtime defaults'}`);
    out.push(`Harness denylist (always wins): ${doc.tools.deny.length ? doc.tools.deny.map((tool) => `\`${tool}\``).join(', ') : 'none'}`);
    out.push('');

    out.push('## Budgets', '');
    out.push('| Scope | Steps | Minutes | Tokens | Cost |', '| --- | --- | --- | --- | --- |');
    out.push(`| Harness cap | ${doc.budgets.harnessMaxSteps || 'unlimited'} | — | — | — |`);
    for (const phase of doc.budgets.phases) out.push(`| ${phase.id} | ${phase.budgets.maxSteps || '∞'} | ${phase.budgets.maxMinutes || '∞'} | ${phase.budgets.maxTokens || '∞'} | ${phase.budgets.maxCostUsd ? `$${phase.budgets.maxCostUsd}` : '∞'} |`);
    out.push(`| **Total** | ${doc.budgets.totals.maxSteps || 'unlimited'} | ${doc.budgets.totals.maxMinutes || 'unlimited'} | ${doc.budgets.totals.maxTokens || 'unlimited'} | ${doc.budgets.totals.maxCostUsd ? `$${doc.budgets.totals.maxCostUsd}` : 'unlimited'} |`, '');

    out.push('## Standards and skills', '', ...lines(doc.standards.expectations), '');
    out.push('### Skills loaded from this scope', '', ...lines(doc.standards.skills.map((skill) => `${skill.name} (\`${skill.key}\`): ${skill.description || 'no description'}`), '_None._'), '');
    out.push('### AGENTS.md starter', '', ...fence(doc.standards.agentsMdDraft), '');
    out.push('### SKILL.md starter', '', ...fence(doc.standards.skillDraft), '');

    out.push('## Policies and limits', '');
    if (!doc.policies.length) out.push('_No agent policy settings were readable._', '');
    else {
        out.push('| Setting | Value | Source |', '| --- | --- | --- |');
        for (const setting of doc.policies) out.push(`| ${cell(setting.label)} | ${cell(valueText(setting.value))} | ${cell(SOURCE_LABEL[setting.source] ?? setting.source)} |`);
        out.push('');
    }

    out.push('## MCP', '');
    if (!doc.mcp.servers.length) out.push('_No MCP servers are registered._', '');
    else {
        for (const server of doc.mcp.servers) out.push(`- **${server.name}** — ${server.url} (${server.enabled ? 'enabled' : 'disabled'})`);
        out.push('');
    }
    out.push(`MCP required by the harness: ${doc.mcp.required ? 'yes' : 'no'}`, '');

    out.push('## Approvals', '');
    out.push('Per phase:', '', ...lines(doc.approvals.phases.map((phase) => `${phase.name}: ${phase.approval === 'before' ? 'a person approves before it runs' : 'a person approves its result'}`), '_No phase approval._'), '');
    out.push(`Granted without a person: ${doc.approvals.autoApprove.length ? doc.approvals.autoApprove.join(', ') : 'nothing'}`, '');
    out.push(`Credentials it may ask for: ${doc.approvals.secrets.length ? doc.approvals.secrets.join(', ') : 'none'}`, '');
    out.push('Every other request (web host, budget beyond the safe limits, credentials, MCP tools, a bigger worker, a risky action) waits in the inbox for a person.', '');

    out.push('## Done means', '');
    out.push(`Required phases: ${doc.completion.requirePhases.length ? doc.completion.requirePhases.map((id) => `\`${id}\``).join(', ') : 'none'}`);
    out.push(`Required outputs: ${doc.completion.requireOutputs.length ? doc.completion.requireOutputs.map((id) => `\`${id}\``).join(', ') : 'none'}`);
    if (doc.completion.verifyCommand) out.push(`Verify command: \`${doc.completion.verifyCommand}\``);
    out.push('', ...lines(doc.completion.criteria), '');

    return `${out.join('\n').trim()}\n`;
}

function valueText(value: string | number | boolean | string[]): string {
    if (Array.isArray(value)) return value.length ? value.join(', ') : 'none';
    if (typeof value === 'boolean') return value ? 'on' : 'off';
    return String(value) || 'empty';
}

/** A Markdown table cell: a pipe or a newline in a setting value must not break the table. */
function cell(value: string): string {
    return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function listHtml(items: readonly string[], empty = 'None.'): string {
    if (!items.length) return `<p class="muted">${escapeHtml(empty)}</p>`;
    return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

/** A self-contained HTML file: the same sections, no script, safe to attach to a ticket. */
export function renderAgentDocHtml(doc: AgentDoc): string {
    const section = (id: string, title: string, body: string) => `<section id="${id}"><h2>${escapeHtml(title)}</h2>${body}</section>`;
    const phases = doc.phases
        .map((phase) =>
            `<article class="phase"><h3>${escapeHtml(phase.name)} <code>${escapeHtml(phase.id)}</code></h3>
<p><strong>Role:</strong> ${escapeHtml(phase.role)} · <strong>Approval:</strong> ${escapeHtml(phase.approval)} · <strong>Budgets:</strong> ${escapeHtml(budgetRows(phase.budgets))}</p>
${phase.requires.length ? `<p><strong>Runs after:</strong> ${escapeHtml(phase.requires.join(', '))}</p>` : ''}
<p><strong>Tools:</strong> ${escapeHtml(phase.tools.effective.join(', ') || 'runtime defaults')}${phase.tools.deny.length ? ` · <strong>Denied:</strong> ${escapeHtml(phase.tools.deny.join(', '))}` : ''}</p>
<p><strong>Output:</strong> ${escapeHtml(phase.output.format)}${phase.output.fields.length ? ` (${escapeHtml(phase.output.fields.join(', '))})` : ''}${phase.stops.length ? ` · <strong>Stops:</strong> ${escapeHtml(phase.stops.join('; '))}` : ''}</p>
<pre>${escapeHtml(phase.prompt || 'No prompt provided.')}</pre></article>`,
        )
        .join('\n');

    const budgetRowsHtml = doc.budgets.phases
        .map((phase) => `<tr><td>${escapeHtml(phase.id)}</td><td>${phase.budgets.maxSteps || '∞'}</td><td>${phase.budgets.maxMinutes || '∞'}</td><td>${phase.budgets.maxTokens || '∞'}</td><td>${phase.budgets.maxCostUsd ? `$${phase.budgets.maxCostUsd}` : '∞'}</td></tr>`)
        .join('');

    const policies = doc.policies.length
        ? `<table><thead><tr><th>Setting</th><th>Value</th><th>Source</th></tr></thead><tbody>${doc.policies
              .map((setting) => `<tr><td>${escapeHtml(setting.label)}</td><td>${escapeHtml(valueText(setting.value))}</td><td>${escapeHtml(SOURCE_LABEL[setting.source] ?? setting.source)}</td></tr>`)
              .join('')}</tbody></table>`
        : '<p class="muted">No agent policy settings were readable.</p>';

    const requiredHtml = `<p><strong>Harness requirements:</strong> ${escapeHtml(doc.required.join(', ') || 'none declared')}</p>`;
    const missingNames = new Set(doc.runtime?.missing.map((issue) => issue.name) ?? []);
    const notAvailable = (doc.runtime?.unavailable ?? []).filter((feature) => !missingNames.has(feature.name));
    const runtimeHtml = doc.runtime
        ? [
              `<p>Runtime: <strong>${escapeHtml(doc.runtime.name)}</strong></p>`,
              requiredHtml,
              `<h3>Available</h3>${listHtml(doc.runtime.available, 'Nothing published.')}`,
              `<h3>Missing</h3>${listHtml(doc.runtime.missing.map((issue) => `${issue.requirement} — ${issue.reason}`), 'Nothing missing.')}`,
              doc.runtime.unverified.length ? `<h3>Unverified</h3>${listHtml(doc.runtime.unverified.map((issue) => `${issue.requirement} — ${issue.reason}`))}` : '',
              notAvailable.length ? `<h3>Not available on this runtime</h3>${listHtml(notAvailable.map((feature) => `${feature.name} — ${feature.reason}`))}` : '',
          ].filter(Boolean).join('\n')
        : `<p class="muted">The runtime did not answer, so capabilities are unknown. The requirements still apply.</p>${requiredHtml}`;

    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>
:root{color-scheme:light dark}body{font:16px/1.55 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1.25rem}
h1{margin-bottom:.25rem}h2{margin-top:2rem;border-bottom:1px solid #8884;padding-bottom:.25rem}
code,pre{font-family:ui-monospace,SFMono-Regular,monospace;font-size:.875rem}pre{background:#8881;padding:.75rem;overflow:auto;border-radius:.5rem;white-space:pre-wrap}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.35rem .6rem;border-bottom:1px solid #8884}
.phase{border:1px solid #8884;border-radius:.75rem;padding:.75rem 1rem;margin:1rem 0}.muted{opacity:.65}
</style></head><body>
<h1>${escapeHtml(doc.title)}</h1>
<p>${escapeHtml(doc.subtitle)} · harness <code>${escapeHtml(doc.harness.id)}</code> v${escapeHtml(doc.harness.version)} · scope <code>${escapeHtml(doc.scope)}</code><br>
Generated ${escapeHtml(doc.generatedAt)}</p>
${doc.harness.description ? `<p>${escapeHtml(doc.harness.description)}</p>` : ''}
${section('abilities', 'What it can do', listHtml(doc.abilities))}
${section('runtime', 'Runtime capabilities', runtimeHtml)}
${section('phases', 'Phases', phases || '<p class="muted">No phases declared.</p>')}
${section(
    'tools',
    'Tools',
    `<p><strong>Allowlist:</strong> ${escapeHtml(doc.tools.allow.join(', ') || 'runtime defaults')}</p>
<p><strong>Denylist (always wins):</strong> ${escapeHtml(doc.tools.deny.join(', ') || 'none')}</p>`,
)}
${section(
    'budgets',
    'Budgets',
    `<table><thead><tr><th>Phase</th><th>Steps</th><th>Minutes</th><th>Tokens</th><th>Cost</th></tr></thead><tbody>
<tr><td><strong>Harness cap</strong></td><td>${doc.budgets.harnessMaxSteps || 'unlimited'}</td><td>—</td><td>—</td><td>—</td></tr>
${budgetRowsHtml}
<tr><td><strong>Total</strong></td><td>${doc.budgets.totals.maxSteps || 'unlimited'}</td><td>${doc.budgets.totals.maxMinutes || 'unlimited'}</td><td>${doc.budgets.totals.maxTokens || 'unlimited'}</td><td>${doc.budgets.totals.maxCostUsd ? `$${doc.budgets.totals.maxCostUsd}` : 'unlimited'}</td></tr>
</tbody></table>`,
)}
${section(
    'standards',
    'Standards and skills',
    `${listHtml(doc.standards.expectations)}
<h3>Skills loaded from this scope</h3>${listHtml(doc.standards.skills.map((skill) => `${skill.name} (${skill.key}): ${skill.description || 'no description'}`))}
<h3>AGENTS.md starter</h3><pre>${escapeHtml(doc.standards.agentsMdDraft)}</pre>
<h3>SKILL.md starter</h3><pre>${escapeHtml(doc.standards.skillDraft)}</pre>`,
)}
${section('policies', 'Policies and limits', policies)}
${section('mcp', 'MCP', `${listHtml(doc.mcp.servers.map((server) => `${server.name} — ${server.url} (${server.enabled ? 'enabled' : 'disabled'})`), 'No MCP servers are registered.')}<p>MCP required by the harness: ${doc.mcp.required ? 'yes' : 'no'}</p>`)}
${section(
    'approvals',
    'Approvals',
    `<h3>Per phase</h3>${listHtml(doc.approvals.phases.map((phase) => `${phase.name}: ${phase.approval === 'before' ? 'a person approves before it runs' : 'a person approves its result'}`), 'No phase approval.')}
<p><strong>Granted without a person:</strong> ${escapeHtml(doc.approvals.autoApprove.join(', ') || 'nothing')}</p>
<p><strong>Credentials it may ask for:</strong> ${escapeHtml(doc.approvals.secrets.join(', ') || 'none')}</p>
<p>Every other request waits in the inbox for a person.</p>`,
)}
${section(
    'done',
    'Done means',
    `<p><strong>Required phases:</strong> ${escapeHtml(doc.completion.requirePhases.join(', ') || 'none')}</p>
<p><strong>Required outputs:</strong> ${escapeHtml(doc.completion.requireOutputs.join(', ') || 'none')}</p>
${doc.completion.verifyCommand ? `<p><strong>Verify:</strong> <code>${escapeHtml(doc.completion.verifyCommand)}</code></p>` : ''}
${listHtml(doc.completion.criteria)}`,
)}
</body></html>
`;
}

/** A safe file name for the download: scope, harness and version, no path characters. */
export function agentDocFileName(doc: AgentDoc, extension: 'md' | 'html'): string {
    const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'agent-doc';
    return `${safe(doc.scope)}-${safe(doc.harness.id)}-v${safe(doc.harness.version)}.${extension}`;
}

// ------------------------------------------------------------------------------------------------ diff

export interface AgentDocDiff {
    identical: boolean;
    lines: string[];
}

/** Compare two harnesses in the same words the page uses, reusing the contract's structural diff. */
export function compareAgentDocs(from: HarnessSpec, to: HarnessSpec): AgentDocDiff {
    const diff = diffHarnessSpecs(from, to);
    const lines: string[] = [];
    if (diff.from.version !== diff.to.version) lines.push(`Version ${diff.from.version} → ${diff.to.version}`);
    if (diff.changedFields.length) lines.push(`Changed at the top level: ${diff.changedFields.join(', ')}`);
    for (const id of diff.addedPhases) lines.push(`Phase added: ${id}`);
    for (const id of diff.removedPhases) lines.push(`Phase removed: ${id}`);
    for (const phase of diff.changedPhases) lines.push(`Phase "${phase.id}" changed: ${phase.changes.join(', ')}`);
    if (diff.tools.added.length) lines.push(`Tools allowed: ${diff.tools.added.join(', ')}`);
    if (diff.tools.removed.length) lines.push(`Tools no longer allowed: ${diff.tools.removed.join(', ')}`);
    if (diff.tools.deniedAdded.length) lines.push(`Tools newly denied: ${diff.tools.deniedAdded.join(', ')}`);
    if (diff.tools.deniedRemoved.length) lines.push(`Tools no longer denied: ${diff.tools.deniedRemoved.join(', ')}`);
    for (const budget of diff.budgets) lines.push(`Budget ${budget.scope} ${budget.field}: ${budget.before || 'unlimited'} → ${budget.after || 'unlimited'}`);
    if (diff.variables.added.length) lines.push(`Variables added: ${diff.variables.added.join(', ')}`);
    if (diff.variables.removed.length) lines.push(`Variables removed: ${diff.variables.removed.join(', ')}`);
    if (diff.variables.changed.length) lines.push(`Variables changed: ${diff.variables.changed.join(', ')}`);
    for (const prompt of diff.prompts) lines.push(`Prompt changed in phase "${prompt.phaseId}"`);
    return { identical: diff.identical, lines };
}
