import { z } from 'zod';

/**
 * Declarative harness definition: the phases an agent runs, the prompts it follows, the tools it may use,
 * the budgets it spends and what "done" means. Pure data: no model, no worker, no React.
 */

export const HARNESS_PHASE_ROLES = [
    'planner',
    'explorer',
    'implementer',
    'verifier',
    'reviewer',
    'publisher',
    'custom',
] as const;
export type HarnessPhaseRole = (typeof HARNESS_PHASE_ROLES)[number];

export const HARNESS_VARIABLE_TYPES = ['string', 'text', 'number', 'boolean', 'enum'] as const;
export type HarnessVariableType = (typeof HARNESS_VARIABLE_TYPES)[number];

export const HARNESS_LAYERS = ['org', 'project', 'repository'] as const;
export type HarnessLayer = (typeof HARNESS_LAYERS)[number];

/** Later layers win; the order is explicit rather than the order the caller passed them in. */
export const HARNESS_LAYER_PRECEDENCE: Record<HarnessLayer, number> = {
    org: 0,
    project: 1,
    repository: 2,
};

export const HARNESS_OUTPUT_FORMATS = ['text', 'markdown', 'json', 'patch'] as const;
export type HarnessOutputFormat = (typeof HARNESS_OUTPUT_FORMATS)[number];

export const HARNESS_STOP_KINDS = ['completion', 'max_steps', 'budget', 'approval', 'custom'] as const;
export type HarnessStopKind = (typeof HARNESS_STOP_KINDS)[number];

export const HARNESS_APPROVAL_KINDS = ['none', 'before', 'after'] as const;
export type HarnessApprovalKind = (typeof HARNESS_APPROVAL_KINDS)[number];

export const HARNESS_REASONING_LEVELS = ['low', 'medium', 'high'] as const;
export type HarnessReasoningLevel = (typeof HARNESS_REASONING_LEVELS)[number];

export const harnessVariableSchema = z.object({
    name: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'variable names must be identifiers'),
    type: z.enum(HARNESS_VARIABLE_TYPES).default('string'),
    required: z.boolean().default(false),
    /** Used when the caller does not supply a value. `null` means "no default". */
    default: z.union([z.string(), z.number(), z.boolean()]).nullable().default(null),
    /** Allowed values when `type` is `enum`. */
    options: z.array(z.string()).default([]),
    description: z.string().trim().max(500).default(''),
});
export type HarnessVariable = z.infer<typeof harnessVariableSchema>;
export type HarnessVariableInput = z.input<typeof harnessVariableSchema>;

/** 0 means "no limit" everywhere, so an unset budget never looks like a hard stop. */
export const harnessBudgetsSchema = z.object({
    maxSteps: z.number().int().nonnegative().default(0),
    maxMinutes: z.number().nonnegative().default(0),
    maxTokens: z.number().int().nonnegative().default(0),
    maxCostUsd: z.number().nonnegative().default(0),
});
export type HarnessBudgets = z.infer<typeof harnessBudgetsSchema>;
export type HarnessBudgetsInput = z.input<typeof harnessBudgetsSchema>;

/** One tool-level approval rule. `tool` is a glob (`*`, `write_*`); the strongest matching mode wins. */
export const harnessApprovalRuleSchema = z.object({
    tool: z.string().trim().min(1).max(120),
    mode: z.enum(HARNESS_APPROVAL_KINDS).default('before'),
});
export type HarnessApprovalRule = z.infer<typeof harnessApprovalRuleSchema>;

export const harnessToolsSchema = z.object({
    /** Empty means "no restriction from this layer" (the runtime's own tool set applies). */
    allow: z.array(z.string()).default([]),
    deny: z.array(z.string()).default([]),
    /** Per-tool approval, applied before the capability request and shown in the Studio. */
    approval: z.array(harnessApprovalRuleSchema).default([]),
});
export type HarnessTools = z.infer<typeof harnessToolsSchema>;

export const HARNESS_HOOK_EVENTS = ['before_tool', 'after_tool'] as const;
export type HarnessHookEvent = (typeof HARNESS_HOOK_EVENTS)[number];

/** A command the harness runs around matching tools in the worker sandbox. Opt-in on the worker. */
export const harnessHookSchema = z.object({
    id: z.string().trim().min(1).max(64).default('hook'),
    event: z.enum(HARNESS_HOOK_EVENTS).default('after_tool'),
    /** Tool globs the hook applies to; empty means every tool. */
    tools: z.array(z.string().trim().min(1).max(120)).default([]),
    command: z.string().trim().min(1).max(500),
    timeoutMs: z.number().int().min(100).max(120_000).default(30_000),
    enabled: z.boolean().default(true),
});
export type HarnessHook = z.infer<typeof harnessHookSchema>;

export const harnessOutputContractSchema = z.object({
    format: z.enum(HARNESS_OUTPUT_FORMATS).default('text'),
    /** Named outputs the phase must produce (a plan, a patch, a verdict...). */
    fields: z.array(z.string().trim().min(1)).default([]),
    /** Free-form JSON-schema pointer or description; compiled but not executed here. */
    schema: z.string().trim().max(2000).default(''),
});
export type HarnessOutputContract = z.infer<typeof harnessOutputContractSchema>;

export const harnessStopConditionSchema = z.object({
    kind: z.enum(HARNESS_STOP_KINDS),
    value: z.string().trim().max(500).default(''),
    description: z.string().trim().max(500).default(''),
});
export type HarnessStopCondition = z.infer<typeof harnessStopConditionSchema>;

/** The provider/model a run should use; every field is optional and absent fields keep the job's own settings. */
export const harnessModelSchema = z.object({
    provider: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    temperature: z.number().min(0).max(2).optional(),
    reasoning: z.enum(HARNESS_REASONING_LEVELS).optional(),
});
export type HarnessModel = z.infer<typeof harnessModelSchema>;
export type HarnessModelInput = z.input<typeof harnessModelSchema>;

/** Knowledge the run should read before working: a bounded search over the project's knowledge sources. */
export const harnessKnowledgeSchema = z.object({
    /** Source names or ids; empty means every source the job can see. */
    sources: z.array(z.string().trim().min(1).max(200)).default([]),
    /** Empty means "use the task as the query". */
    query: z.string().trim().max(500).default(''),
    maxChars: z.number().int().positive().max(200_000).default(12_000),
});
export type HarnessKnowledge = z.infer<typeof harnessKnowledgeSchema>;
export type HarnessKnowledgeInput = z.input<typeof harnessKnowledgeSchema>;

/** Capabilities a single phase narrows: merged with the harness level, never widened past it. */
export const harnessPhaseCapabilitiesSchema = z.object({
    /** MCP server names; empty means "whatever the harness level selected". */
    mcp: z.array(z.string().trim().min(1).max(120)).default([]),
    /** Skill keys; empty means "whatever the harness level selected". */
    skills: z.array(z.string().trim().min(1).max(120)).default([]),
    knowledge: harnessKnowledgeSchema.partial().optional(),
});
export type HarnessPhaseCapabilities = z.infer<typeof harnessPhaseCapabilitiesSchema>;
export type HarnessPhaseCapabilitiesInput = z.input<typeof harnessPhaseCapabilitiesSchema>;

export const harnessPhaseSchema = z.object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(120),
    role: z.enum(HARNESS_PHASE_ROLES).default('custom'),
    /** Supports `{{variable}}` placeholders; rendered by the compiler. */
    prompt: z.string().default(''),
    /** Event kinds that select this phase. Empty means every run. */
    triggers: z.array(z.string().trim().min(1)).default([]),
    /** Phase ids that must run first. Used for reachability and simulation ordering. */
    requires: z.array(z.string()).default([]),
    tools: harnessToolsSchema.default({ allow: [], deny: [], approval: [] }),
    budgets: harnessBudgetsSchema.default({ maxSteps: 0, maxMinutes: 0, maxTokens: 0, maxCostUsd: 0 }),
    outputContract: harnessOutputContractSchema.default({ format: 'text', fields: [], schema: '' }),
    stopConditions: z.array(harnessStopConditionSchema).default([]),
    /** A person must approve before or after this phase. */
    approval: z.enum(HARNESS_APPROVAL_KINDS).default('none'),
    /** Hook library commands attached to this phase; they run around the phase's matching tools. */
    hooks: z.array(harnessHookSchema).default([]),
    /** Phase-level model routing; absent fields keep the harness/job setting. */
    model: harnessModelSchema.optional(),
    /** A safe boolean expression over checks, outputs, context and variables; empty means "always run". */
    when: z.string().trim().max(500).default(''),
    /** Phase-level MCP, skills and knowledge narrowing, merged over the harness level. */
    capabilities: harnessPhaseCapabilitiesSchema.optional(),
});
export type HarnessPhase = z.infer<typeof harnessPhaseSchema>;
export type HarnessPhaseInput = z.input<typeof harnessPhaseSchema>;

export const harnessSubagentBudgetSchema = z.object({
    /** 0 means no limit from the harness (the repository policy still applies). */
    maxSteps: z.number().int().nonnegative().default(0),
    maxMinutes: z.number().nonnegative().default(0),
});
export type HarnessSubagentBudget = z.infer<typeof harnessSubagentBudgetSchema>;
export type HarnessSubagentBudgetInput = z.input<typeof harnessSubagentBudgetSchema>;

export const harnessSubagentsSchema = z.object({
    enabled: z.boolean().default(true),
    /** Hard cap for this run. 0 means no sub-agent may be spawned. */
    max: z.number().int().nonnegative().max(50).default(0),
    /** Roles the sub-agents may take; empty means the runtime default. */
    roles: z.array(z.string().trim().min(1).max(64)).default([]),
    budget: harnessSubagentBudgetSchema.optional(),
});
export type HarnessSubagents = z.infer<typeof harnessSubagentsSchema>;
export type HarnessSubagentsInput = z.input<typeof harnessSubagentsSchema>;

/** The provider/model a run should use; every field is optional and absent fields keep the job's own settings. */
/** The normalized capabilities a spec asks the run for. Absent groups are `null`; empty lists mean "unrestricted". */
export interface HarnessResolvedCapabilities {
    /** MCP server names; empty means every enabled server. */
    mcp: string[];
    /** Skill keys to inject; empty means every effective project skill. */
    skills: string[];
    knowledge: { sources: string[]; query: string; maxChars: number } | null;
    subagents: { enabled: boolean; max: number; roles: string[]; budget: { maxSteps: number; maxMinutes: number } | null } | null;
    model: { provider: string | null; model: string | null; temperature: number | null; reasoning: HarnessReasoningLevel | null } | null;
}

const uniqueStrings = (values: readonly string[]): string[] => [...new Set(values)];

/** Resolve the declared capabilities without touching a store, a model or a worker. */
export function resolveHarnessCapabilities(spec: HarnessSpec): HarnessResolvedCapabilities {
    return {
        mcp: uniqueStrings(spec.mcp),
        skills: uniqueStrings(spec.skills),
        knowledge: spec.knowledge
            ? { sources: uniqueStrings(spec.knowledge.sources), query: spec.knowledge.query, maxChars: spec.knowledge.maxChars }
            : null,
        subagents: spec.subagents
            ? {
                  enabled: spec.subagents.enabled,
                  max: spec.subagents.max,
                  roles: uniqueStrings(spec.subagents.roles),
                  budget: spec.subagents.budget
                      ? { maxSteps: spec.subagents.budget.maxSteps, maxMinutes: spec.subagents.budget.maxMinutes }
                      : null,
              }
            : null,
        model: spec.model
            ? {
                  provider: spec.model.provider ?? null,
                  model: spec.model.model ?? null,
                  temperature: spec.model.temperature ?? null,
                  reasoning: spec.model.reasoning ?? null,
              }
            : null,
    };
}

export const harnessCompletionContractSchema = z.object({
    /** Phase ids that must have run before the job counts as done. */
    requirePhases: z.array(z.string()).default([]),
    /** Named outputs that must exist. */
    requireOutputs: z.array(z.string().trim().min(1)).default([]),
    /** Human/agent-checkable success criteria. */
    criteria: z.array(z.string().trim().min(1)).default([]),
    /** Proof command, e.g. `bun run test`; simulated but never executed here. */
    verifyCommand: z.string().trim().max(2000).default(''),
});
export type HarnessCompletionContract = z.infer<typeof harnessCompletionContractSchema>;

export const HARNESS_ENVIRONMENT_KINDS = ['postgres', 'redis', 'browser', 'custom'] as const;
export type HarnessEnvironmentKind = (typeof HARNESS_ENVIRONMENT_KINDS)[number];

/** A named service the harness needs from the project's existing environments. */
export const harnessEnvironmentDependencySchema = z.object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(HARNESS_ENVIRONMENT_KINDS).default('custom'),
    required: z.boolean().default(true),
});
export type HarnessEnvironmentDependency = z.infer<typeof harnessEnvironmentDependencySchema>;

/** Another stored harness this one inherits from and overrides. */
export const harnessExtendsSchema = z.object({
    kind: z.string().trim().min(2).max(40).default('harness'),
    scope: z.string().trim().min(1).max(200),
    key: z.string().trim().min(1).max(120),
    /** Pin the base to this version; absent means the current one. */
    version: z.coerce.number().int().min(1).optional(),
});
export type HarnessExtends = z.infer<typeof harnessExtendsSchema>;
export type HarnessExtendsInput = z.input<typeof harnessExtendsSchema>;

export const harnessSpecSchema = z.object({
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(200),
    version: z
        .string()
        .trim()
        .regex(/^\d+\.\d+\.\d+$/, 'version must be semver'),
    description: z.string().trim().max(2000).default(''),
    /** Runtime features the harness needs (`streaming`, `sandbox`, ...). */
    requiredCapabilities: z.array(z.string().trim().min(1)).default([]),
    variables: z.array(harnessVariableSchema).default([]),
    phases: z.array(harnessPhaseSchema).default([]),
    completion: harnessCompletionContractSchema.default({ requirePhases: [], requireOutputs: [], criteria: [], verifyCommand: '' }),
    tools: harnessToolsSchema.default({ allow: [], deny: [], approval: [] }),
    /** MCP servers the run should get; empty means every enabled server. */
    mcp: z.array(z.string().trim().min(1).max(120)).default([]),
    /** Skill keys to inject into the prompt; empty means every effective project skill. */
    skills: z.array(z.string().trim().min(1).max(120)).default([]),
    knowledge: harnessKnowledgeSchema.optional(),
    subagents: harnessSubagentsSchema.optional(),
    model: harnessModelSchema.optional(),
    /** Pre/post tool commands, opt-in on the worker. */
    hooks: z.array(harnessHookSchema).default([]),
    /** Named services the run needs; the executor attaches them or refuses before the job starts. */
    environments: z.array(harnessEnvironmentDependencySchema).default([]),
    /** Harness-wide step cap. 0 means unlimited. */
    maxSteps: z.number().int().nonnegative().default(0),
    /** Stored base harness whose fields this document inherits; absent means standalone. */
    extends: harnessExtendsSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
});
export type HarnessSpec = z.infer<typeof harnessSpecSchema>;
export type HarnessSpecInput = z.input<typeof harnessSpecSchema>;

export const harnessPhasePatchSchema = harnessPhaseSchema.partial().extend({
    id: z.string().trim().min(1).max(64),
    tools: harnessToolsSchema.partial().optional(),
    budgets: harnessBudgetsSchema.partial().optional(),
    outputContract: harnessOutputContractSchema.partial().optional(),
});
export type HarnessPhasePatch = z.infer<typeof harnessPhasePatchSchema>;

export const harnessVariablePatchSchema = harnessVariableSchema.partial().extend({
    name: z.string().trim().min(1).max(64),
});
export type HarnessVariablePatch = z.infer<typeof harnessVariablePatchSchema>;

export const harnessSpecPatchSchema = harnessSpecSchema.partial().extend({
    tools: harnessToolsSchema.partial().optional(),
    completion: harnessCompletionContractSchema.partial().optional(),
    variables: z.array(harnessVariablePatchSchema).optional(),
    phases: z.array(harnessPhasePatchSchema).optional(),
    knowledge: harnessKnowledgeSchema.partial().optional(),
    subagents: harnessSubagentsSchema.partial().extend({ budget: harnessSubagentBudgetSchema.partial().optional() }).optional(),
    model: harnessModelSchema.partial().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});
export type HarnessSpecPatch = z.infer<typeof harnessSpecPatchSchema>;

export const harnessLayerSchema = z.object({
    layer: z.enum(HARNESS_LAYERS),
    spec: harnessSpecPatchSchema,
});
export type HarnessLayerSpec = z.infer<typeof harnessLayerSchema>;

/** Flat provenance map: `"phases.impl.prompt" -> "project"`. */
export type HarnessProvenance = Record<string, HarnessLayer>;

export interface MergedHarness {
    spec: HarnessSpec;
    provenance: HarnessProvenance;
    /** The layers that took part, in precedence order. */
    layers: HarnessLayerSpec[];
}

const EMPTY_BUDGETS: HarnessBudgets = { maxSteps: 0, maxMinutes: 0, maxTokens: 0, maxCostUsd: 0 };

function emptySpec(): HarnessSpec {
    return {
        id: 'harness',
        name: 'Harness',
        version: '1.0.0',
        description: '',
        requiredCapabilities: [],
        variables: [],
        phases: [],
        completion: { requirePhases: [], requireOutputs: [], criteria: [], verifyCommand: '' },
        tools: { allow: [], deny: [], approval: [] },
        mcp: [],
        skills: [],
        hooks: [],
        environments: [],
        maxSteps: 0,
        metadata: {},
    };
}

function union(into: string[], add: readonly string[]): string[] {
    const seen = new Set(into);
    for (const value of add) seen.add(value);
    return [...seen];
}

function mergeTools(
    base: HarnessTools,
    patch: { allow?: string[] | undefined; deny?: string[] | undefined; approval?: HarnessApprovalRule[] | undefined },
    layer: HarnessLayer,
    provenance: HarnessProvenance,
    prefix: string,
): HarnessTools {
    const rules = new Map(base.approval.map((rule) => [rule.tool, rule]));
    for (const rule of patch.approval ?? []) {
        rules.set(rule.tool, rule);
        provenance[`${prefix}.approval.${rule.tool}`] = layer;
    }
    const next: HarnessTools = {
        allow: union(base.allow, patch.allow ?? []),
        deny: union(base.deny, patch.deny ?? []),
        approval: [...rules.values()],
    };
    for (const tool of patch.allow ?? []) provenance[`${prefix}.allow.${tool}`] = layer;
    for (const tool of patch.deny ?? []) provenance[`${prefix}.deny.${tool}`] = layer;
    return next;
}

function mergeBudgets(
    base: HarnessBudgets,
    patch: Partial<HarnessBudgets> | undefined,
    layer: HarnessLayer,
    provenance: HarnessProvenance,
    prefix: string,
): HarnessBudgets {
    const next = { ...base };
    if (!patch) return next;
    for (const field of Object.keys(EMPTY_BUDGETS) as (keyof HarnessBudgets)[]) {
        const value = patch[field];
        if (value === undefined) continue;
        next[field] = value;
        provenance[`${prefix}.${field}`] = layer;
    }
    return next;
}

function mergeKnowledge(
    base: HarnessKnowledge | undefined,
    patch: { sources?: string[] | undefined; query?: string | undefined; maxChars?: number | undefined },
    layer: HarnessLayer,
    provenance: HarnessProvenance,
): HarnessKnowledge {
    const next: HarnessKnowledge = {
        sources: union(base?.sources ?? [], patch.sources ?? []),
        query: patch.query ?? base?.query ?? '',
        maxChars: patch.maxChars ?? base?.maxChars ?? 12_000,
    };
    if (patch.sources) provenance['knowledge.sources'] = layer;
    if (patch.query !== undefined) provenance['knowledge.query'] = layer;
    if (patch.maxChars !== undefined) provenance['knowledge.maxChars'] = layer;
    return harnessKnowledgeSchema.parse(next);
}

function mergeSubagents(
    base: HarnessSubagents | undefined,
    patch: { enabled?: boolean; max?: number; roles?: string[]; budget?: { maxSteps?: number; maxMinutes?: number } },
    layer: HarnessLayer,
    provenance: HarnessProvenance,
): HarnessSubagents {
    const next: HarnessSubagents = {
        enabled: patch.enabled ?? base?.enabled ?? true,
        max: patch.max ?? base?.max ?? 0,
        roles: union(base?.roles ?? [], patch.roles ?? []),
        ...(base?.budget || patch.budget
            ? {
                  budget: {
                      maxSteps: patch.budget?.maxSteps ?? base?.budget?.maxSteps ?? 0,
                      maxMinutes: patch.budget?.maxMinutes ?? base?.budget?.maxMinutes ?? 0,
                  },
              }
            : {}),
    };
    for (const field of ['enabled', 'max', 'roles'] as const) {
        if (patch[field] !== undefined) provenance[`subagents.${field}`] = layer;
    }
    for (const field of ['maxSteps', 'maxMinutes'] as const) {
        if (patch.budget?.[field] !== undefined) provenance[`subagents.budget.${field}`] = layer;
    }
    return harnessSubagentsSchema.parse(next);
}

function mergeModel(
    base: HarnessModel | undefined,
    patch: Partial<HarnessModel>,
    layer: HarnessLayer,
    provenance: HarnessProvenance,
): HarnessModel {
    const next: HarnessModel = { ...base, ...patch };
    for (const field of ['provider', 'model', 'temperature', 'reasoning'] as const) {
        if (patch[field] !== undefined) provenance[`model.${field}`] = layer;
    }
    return harnessModelSchema.parse(next);
}

function mergePhase(
    base: HarnessPhase | undefined,
    patch: HarnessPhasePatch,
    layer: HarnessLayer,
    provenance: HarnessProvenance,
): HarnessPhase {
    const prefix = `phases.${patch.id}`;
    const next: HarnessPhase =
        base ??
        ({
            id: patch.id,
            name: patch.name ?? patch.id,
            role: patch.role ?? 'custom',
            prompt: '',
            triggers: [],
            requires: [],
            tools: { allow: [], deny: [], approval: [] },
            budgets: { ...EMPTY_BUDGETS },
            outputContract: { format: 'text', fields: [], schema: '' },
            stopConditions: [],
            approval: 'none',
            hooks: [],
            when: '',
        } satisfies HarnessPhase);

    if (patch.name !== undefined) {
        next.name = patch.name;
        provenance[`${prefix}.name`] = layer;
    }
    if (patch.role !== undefined) {
        next.role = patch.role;
        provenance[`${prefix}.role`] = layer;
    }
    if (patch.prompt !== undefined) {
        next.prompt = patch.prompt;
        provenance[`${prefix}.prompt`] = layer;
    }
    if (patch.triggers !== undefined) {
        next.triggers = [...patch.triggers];
        provenance[`${prefix}.triggers`] = layer;
    }
    if (patch.requires !== undefined) {
        next.requires = [...patch.requires];
        provenance[`${prefix}.requires`] = layer;
    }
    if (patch.approval !== undefined) {
        next.approval = patch.approval;
        provenance[`${prefix}.approval`] = layer;
    }
    if (patch.hooks !== undefined) {
        next.hooks = [...patch.hooks];
        provenance[`${prefix}.hooks`] = layer;
    }
    if (patch.when !== undefined) {
        next.when = patch.when;
        provenance[`${prefix}.when`] = layer;
    }
    if (patch.capabilities !== undefined) {
        const baseCapabilities = next.capabilities ?? { mcp: [], skills: [] };
        next.capabilities = {
            mcp: union(baseCapabilities.mcp, patch.capabilities.mcp ?? []),
            skills: union(baseCapabilities.skills, patch.capabilities.skills ?? []),
            ...(baseCapabilities.knowledge || patch.capabilities.knowledge
                ? { knowledge: { ...baseCapabilities.knowledge, ...patch.capabilities.knowledge } }
                : {}),
        } as HarnessPhase['capabilities'];
        provenance[`${prefix}.capabilities`] = layer;
    }
    if (patch.model !== undefined) {
        next.model = { ...next.model, ...patch.model };
        for (const field of ['provider', 'model', 'temperature', 'reasoning'] as const) {
            if (patch.model[field] !== undefined) provenance[`${prefix}.model.${field}`] = layer;
        }
    }
    if (patch.tools !== undefined) {
        next.tools = mergeTools(next.tools, patch.tools, layer, provenance, `${prefix}.tools`);
    }
    if (patch.budgets !== undefined) {
        next.budgets = mergeBudgets(next.budgets, patch.budgets, layer, provenance, `${prefix}.budgets`);
    }
    if (patch.outputContract !== undefined) {
        next.outputContract = { ...next.outputContract, ...patch.outputContract };
        for (const field of Object.keys(patch.outputContract)) {
            provenance[`${prefix}.outputContract.${field}`] = layer;
        }
    }
    if (patch.stopConditions !== undefined) {
        next.stopConditions = [...patch.stopConditions];
        provenance[`${prefix}.stopConditions`] = layer;
    }
    provenance[prefix] = base ? (provenance[prefix] ?? layer) : layer;
    return harnessPhaseSchema.parse(next);
}

/**
 * Merge layers in `org < project < repository` precedence.
 * Phases merge by id, tools union (deny always wins at execution), budgets and prompts override.
 */
export function mergeHarnessLayers(layers: readonly HarnessLayerSpec[]): MergedHarness {
    if (layers.length === 0) throw new Error('mergeHarnessLayers needs at least one layer');
    const ordered = [...layers].sort((a, b) => HARNESS_LAYER_PRECEDENCE[a.layer] - HARNESS_LAYER_PRECEDENCE[b.layer]);
    const provenance: HarnessProvenance = {};
    const spec = emptySpec();

    for (const { layer, spec: patch } of ordered) {
        if (patch.id !== undefined) {
            spec.id = patch.id;
            provenance.id = layer;
        }
        if (patch.name !== undefined) {
            spec.name = patch.name;
            provenance.name = layer;
        }
        if (patch.version !== undefined) {
            spec.version = patch.version;
            provenance.version = layer;
        }
        if (patch.description !== undefined) {
            spec.description = patch.description;
            provenance.description = layer;
        }
        if (patch.maxSteps !== undefined) {
            spec.maxSteps = patch.maxSteps;
            provenance.maxSteps = layer;
        }

        if (patch.requiredCapabilities !== undefined) {
            spec.requiredCapabilities = union(spec.requiredCapabilities, patch.requiredCapabilities);
            for (const capability of patch.requiredCapabilities) {
                provenance[`requiredCapabilities.${capability}`] = layer;
            }
        }

        if (patch.tools !== undefined) {
            spec.tools = mergeTools(spec.tools, patch.tools, layer, provenance, 'tools');
        }

        if (patch.mcp !== undefined) {
            spec.mcp = union(spec.mcp, patch.mcp);
            for (const name of patch.mcp) provenance[`mcp.${name}`] = layer;
        }

        if (patch.skills !== undefined) {
            spec.skills = union(spec.skills, patch.skills);
            for (const key of patch.skills) provenance[`skills.${key}`] = layer;
        }

        if (patch.knowledge !== undefined) {
            spec.knowledge = mergeKnowledge(spec.knowledge, patch.knowledge, layer, provenance);
        }

        if (patch.subagents !== undefined) {
            spec.subagents = mergeSubagents(spec.subagents, patch.subagents, layer, provenance);
        }

        if (patch.model !== undefined) {
            spec.model = mergeModel(spec.model, patch.model, layer, provenance);
        }

        if (patch.hooks !== undefined) {
            const hooks = new Map(spec.hooks.map((hook) => [hook.id, hook]));
            for (const hook of patch.hooks) {
                hooks.set(hook.id, hook);
                provenance[`hooks.${hook.id}`] = layer;
            }
            spec.hooks = [...hooks.values()];
        }

        if (patch.environments !== undefined) {
            const environments = new Map(spec.environments.map((dependency) => [dependency.name, dependency]));
            for (const dependency of patch.environments) {
                environments.set(dependency.name, dependency);
                provenance[`environments.${dependency.name}`] = layer;
            }
            spec.environments = [...environments.values()];
        }

        if (patch.metadata !== undefined) {
            for (const [key, value] of Object.entries(patch.metadata)) {
                spec.metadata[key] = value;
                provenance[`metadata.${key}`] = layer;
            }
        }

        for (const variablePatch of patch.variables ?? []) {
            const existing = spec.variables.find((variable) => variable.name === variablePatch.name);
            if (!existing) {
                const created = harnessVariableSchema.parse(variablePatch);
                spec.variables.push(created);
                provenance[`variables.${created.name}`] = layer;
                continue;
            }
            for (const field of ['type', 'required', 'default', 'options', 'description'] as const) {
                const value = variablePatch[field];
                if (value === undefined) continue;
                Object.assign(existing, { [field]: value });
                provenance[`variables.${existing.name}.${field}`] = layer;
            }
            provenance[`variables.${existing.name}`] = provenance[`variables.${existing.name}`] ?? layer;
        }

        for (const phasePatch of patch.phases ?? []) {
            const index = spec.phases.findIndex((phase) => phase.id === phasePatch.id);
            if (index === -1) {
                spec.phases.push(mergePhase(undefined, phasePatch, layer, provenance));
            } else {
                spec.phases[index] = mergePhase(spec.phases[index], phasePatch, layer, provenance);
            }
        }

        if (patch.completion !== undefined) {
            for (const field of ['requirePhases', 'requireOutputs', 'criteria'] as const) {
                const value = patch.completion[field];
                if (value === undefined) continue;
                spec.completion[field] = union(spec.completion[field], value);
                for (const item of value) provenance[`completion.${field}.${item}`] = layer;
                provenance[`completion.${field}`] = layer;
            }
            if (patch.completion.verifyCommand !== undefined) {
                spec.completion.verifyCommand = patch.completion.verifyCommand;
                provenance['completion.verifyCommand'] = layer;
            }
        }
    }

    return { spec: harnessSpecSchema.parse(spec), provenance, layers: ordered };
}

export function provenanceOf(provenance: HarnessProvenance, path: string): HarnessLayer | null {
    return provenance[path] ?? null;
}

/** The tools a phase may actually use: phase allowlist over the harness allowlist, minus both denylists. */
export function effectiveHarnessTools(spec: HarnessSpec, phase: HarnessPhase): string[] {
    const allow = phase.tools.allow.length > 0 ? phase.tools.allow : spec.tools.allow;
    const deny = new Set([...spec.tools.deny, ...phase.tools.deny]);
    return allow.filter((tool) => !deny.has(tool));
}
