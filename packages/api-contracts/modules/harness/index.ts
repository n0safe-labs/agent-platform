import { oc } from '@orpc/contract';
import { z } from 'zod';
import { documentSchema } from '../documents';
import { harnessRuntimeCapabilitySchema } from './capabilities';
import { harnessCapabilityInventorySchema, harnessCapabilityReportSchema } from './capability-requirements';
import {
    harnessExperimentConfigSchema,
    harnessExperimentOutcomeInputSchema,
    harnessExperimentOutcomeSchema,
    harnessExperimentReportSchema,
} from './experiments';
import { harnessHookLibraryEntrySchema, harnessHookLibraryItemSchema, harnessHookSafetySchema } from './hook-library';
import { harnessContractFieldSchema, harnessOutputContractBuildSchema } from './output-contract-builder';
import { HARNESS_POLICY_PRESET_IDS } from './presets';
import { harnessPromptDiffSchema } from './prompt-diff';
import {
    HARNESS_OUTPUT_FORMATS,
    HARNESS_PHASE_ROLES,
    harnessLayerSchema,
    harnessOutputContractSchema,
    harnessPhaseSchema,
    harnessSpecSchema,
    harnessVariableSchema,
} from './spec';
import { HARNESS_TEMPLATE_IDS } from './templates';
import { harnessPromptIssueSchema, harnessPromptPreviewSchema, harnessPromptSuggestionSchema } from './editor';
import { harnessCostSimulationSchema, harnessModelPriceSchema } from './cost-simulator';
import { harnessExplanationSchema } from './explain';
import { harnessRolloutDecisionSchema, harnessRolloutEnforcementSchema, harnessRolloutOutcomeSchema, harnessRolloutPlanSchema } from './rollout';
import { harnessPhaseSnippetSchema } from './snippets';
import { harnessScorecardsSchema } from './scorecards';
import { harnessRunRecordSchema, harnessUsageReportSchema } from './usage';

export * from './spec';
export * from './variables';
export * from './compile';
export * from './lint';
export * from './simulate';
export * from './capabilities';
export * from './routing';
export * from './versions';
export * from './prompts';
export * from './conformance';
export * from './approval';
export * from './hooks';
export * from './output-contract';
export * from './environments';
export * from './import-config';
export * from './dag';
export * from './fixes';
export * from './templates';
export * from './variable-inference';
export * from './estimate';
export * from './trend';
export * from './experiments';
export * from './output-contract-builder';
export * from './prompt-diff';
export * from './hook-library';
export * from './capability-requirements';
export * from './usage';
export * from './composition';
export * from './presets';
export * from './migration';
export * from './conditions';
export * from './phase-capabilities';
export * from './health';
export * from './editor';
export * from './cost-simulator';
export * from './rollout';
export * from './explain';
export * from './snippets';
export * from './scorecards';

/** Names used by the studio integration. */
export { diffHarnessSpecs as diffHarnessVersions } from './versions';
export { checkHarnessCapabilities as checkCapabilities } from './capabilities';

const harnessDocumentRefSchema = z.object({
    kind: z.string().trim().min(2).max(40).default('harness'),
    scope: z.string().trim().min(1).max(200).default('global'),
    key: z.string().trim().min(1).max(120),
    version: z.coerce.number().int().min(1).optional(),
});

const harnessLintCodeSchema = z.enum([
    'duplicate_phase_id',
    'no_phases',
    'unreachable_phase',
    'missing_phase_reference',
    'missing_completion_contract',
    'unsafe_tool_grant',
    'unknown_tool',
    'unknown_mcp_server',
    'unknown_skill',
    'unknown_knowledge_source',
    'unknown_subagent_role',
    'invalid_model',
    'invalid_subagents',
    'missing_prompt',
    'budget_conflict',
    'unresolved_variable',
    'invalid_condition',
    'phase_capability_conflict',
    'composition_cycle',
    'composition_missing_base',
    'composition_invalid_base',
]);

const lintIssueSchema = z.object({
    code: harnessLintCodeSchema,
    severity: z.enum(['error', 'warning']),
    message: z.string(),
    phaseId: z.string().nullable(),
});

const capabilityGapSchema = z.object({
    capability: z.string(),
    kind: z.enum(['feature', 'tool', 'provider']),
    name: z.string(),
    reason: z.string(),
});

const resolvedCapabilitiesSchema = z.object({
    mcp: z.array(z.string()),
    skills: z.array(z.string()),
    knowledge: z
        .object({ sources: z.array(z.string()), query: z.string(), maxChars: z.number() })
        .nullable(),
    subagents: z
        .object({
            enabled: z.boolean(),
            max: z.number(),
            roles: z.array(z.string()),
            budget: z.object({ maxSteps: z.number(), maxMinutes: z.number() }).nullable(),
        })
        .nullable(),
    model: z
        .object({
            provider: z.string().nullable(),
            model: z.string().nullable(),
            temperature: z.number().nullable(),
            reasoning: z.enum(['low', 'medium', 'high']).nullable(),
        })
        .nullable(),
});

const lintReportSchema = z.object({
    document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
    ok: z.boolean(),
    issues: z.array(lintIssueSchema),
    errors: z.array(lintIssueSchema),
    warnings: z.array(lintIssueSchema),
    resolvedCapabilities: resolvedCapabilitiesSchema,
    capabilities: z.object({
        required: z.array(z.string()),
        checked: z.boolean(),
        satisfied: z.array(z.string()),
        missing: z.array(capabilityGapSchema),
    }),
});

const specDiffSchema = z.object({
    identical: z.boolean(),
    from: z.object({ id: z.string(), name: z.string(), version: z.string() }),
    to: z.object({ id: z.string(), name: z.string(), version: z.string() }),
    changedFields: z.array(z.string()),
    addedPhases: z.array(z.string()),
    removedPhases: z.array(z.string()),
    changedPhases: z.array(z.object({ id: z.string(), changes: z.array(z.string()) })),
    tools: z.object({
        added: z.array(z.string()),
        removed: z.array(z.string()),
        deniedAdded: z.array(z.string()),
        deniedRemoved: z.array(z.string()),
    }),
    prompts: z.array(z.object({ phaseId: z.string(), before: z.string(), after: z.string() })),
    budgets: z.array(z.object({ scope: z.string(), field: z.string(), before: z.number(), after: z.number() })),
    variables: z.object({ added: z.array(z.string()), removed: z.array(z.string()), changed: z.array(z.string()) }),
});

const recordedSampleSchema = z.object({
    name: z.string().trim().min(1).max(200),
    task: z.string().max(2000).optional(),
    variables: z.record(z.string(), z.unknown()).optional(),
    expected: z.object({
        compileOk: z.boolean().optional(),
        lintOk: z.boolean().optional(),
        lintCodes: z.array(z.string()).optional(),
        phaseIds: z.array(z.string()).optional(),
        output: z
            .object({
                contract: harnessOutputContractSchema,
                text: z.string(),
                ok: z.boolean(),
            })
            .optional(),
    }),
    previousStatus: z.enum(['passed', 'failed']).optional(),
});

const sampleResultSchema = z.object({
    name: z.string(),
    passed: z.boolean(),
    regression: z.boolean(),
    failures: z.array(z.string()),
    compile: z.unknown(),
    lint: z.unknown(),
});

const budgetsSchema = z.object({
    maxSteps: z.number(),
    maxMinutes: z.number(),
    maxTokens: z.number(),
    maxCostUsd: z.number(),
});

const dagNodeSchema = z.object({
    id: z.string(),
    name: z.string(),
    role: z.enum(HARNESS_PHASE_ROLES),
    level: z.number(),
    requires: z.array(z.string()),
    tools: z.array(z.string()),
    budgets: budgetsSchema,
    unreachable: z.boolean(),
    cyclic: z.boolean(),
});

const dagSchema = z.object({
    nodes: z.array(dagNodeSchema),
    edges: z.array(z.object({ from: z.string(), to: z.string() })),
    levels: z.array(z.array(z.string())),
    cycles: z.array(z.array(z.string())),
    cyclic: z.array(z.string()),
    unreachable: z.array(z.string()),
    missingRequires: z.array(z.object({ phaseId: z.string(), requires: z.array(z.string()) })),
});

const lintFixSchema = z.object({
    id: z.string(),
    code: harnessLintCodeSchema,
    phaseId: z.string().nullable(),
    title: z.string(),
    description: z.string(),
    patches: z.array(z.object({ path: z.string(), before: z.unknown(), after: z.unknown() })),
    payload: z.unknown(),
});

const templateEntrySchema = z.object({
    id: z.enum(HARNESS_TEMPLATE_IDS),
    name: z.string(),
    description: z.string(),
    phaseCount: z.number(),
    tools: z.array(z.string()),
    variables: z.array(z.string()),
    spec: harnessSpecSchema,
});

const variableInferenceSchema = z.object({
    variables: z.array(harnessVariableSchema),
    warnings: z.array(z.string()),
});

const costAssumptionsSchema = z.object({
    charsPerToken: z.number().positive(),
    toolDefinitionTokens: z.number().nonnegative(),
    defaultStepsPerPhase: z.number().int().positive(),
    outputTokensPerStep: z.number().int().nonnegative(),
    inputUsdPerMillion: z.number().nonnegative(),
    outputUsdPerMillion: z.number().nonnegative(),
});

const phaseCostEstimateSchema = z.object({
    phaseId: z.string(),
    name: z.string(),
    role: z.enum(HARNESS_PHASE_ROLES),
    promptChars: z.number(),
    promptTokens: z.number(),
    contextTokensPerStep: z.number(),
    toolTokens: z.number(),
    steps: z.number(),
    stepsFromBudget: z.boolean(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    totalTokens: z.number(),
    costUsd: z.number(),
    budgets: budgetsSchema,
    overBudget: z.array(z.string()),
});

const costEstimateSchema = z.object({
    phases: z.array(phaseCostEstimateSchema),
    totals: z.object({ steps: z.number(), inputTokens: z.number(), outputTokens: z.number(), totalTokens: z.number(), costUsd: z.number() }),
    assumptions: costAssumptionsSchema,
    assumptionLines: z.array(z.string()),
    warnings: z.array(z.string()),
    overBudget: z.boolean(),
});

const conformancePointSchema = z.object({
    at: z.string(),
    documentVersion: z.number(),
    score: z.number(),
    total: z.number(),
    passed: z.number(),
    failed: z.number(),
    regressions: z.number(),
});

const conformanceTrendSchema = z.object({
    harnessKey: z.string(),
    points: z.array(conformancePointSchema),
    latest: conformancePointSchema.nullable(),
    previous: conformancePointSchema.nullable(),
    delta: z.number(),
    regressed: z.boolean(),
    runs: z.number(),
});

const harnessExperimentRefInputSchema = z.object({
    scope: z.string().trim().min(1).max(200),
    key: z.string().trim().min(1).max(120),
});

const harnessVariantDocumentSchema = z.object({
    kind: z.string(),
    scope: z.string(),
    key: z.string(),
    version: z.number().nullable(),
});

const harnessExperimentAssignmentSchema = z.object({
    jobId: z.string(),
    percentage: z.number(),
    bucket: z.number(),
    variant: z.enum(['a', 'b']),
    document: harnessVariantDocumentSchema,
});

const harnessPromptSourceSchema = z.union([
    z.object({ text: z.string().max(50_000) }),
    z.object({ document: harnessDocumentRefSchema, phaseId: z.string().trim().min(1).max(64).optional() }),
]);

const harnessHookAttachSchema = z.object({
    document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
    spec: harnessSpecSchema,
    attached: z.array(z.string()),
    safety: z.array(harnessHookSafetySchema.extend({ key: z.string() })),
    saved: z.boolean(),
    warnings: z.array(z.string()),
});

const harnessPolicyPresetSchema = z.object({
    id: z.enum(['safe', 'balanced', 'autonomous']),
    name: z.string(),
    description: z.string(),
    allow: z.array(z.string()),
    deny: z.array(z.string()),
    approval: z.array(z.object({ tool: z.string(), mode: z.enum(['none', 'before', 'after']) })),
    phaseApproval: z.enum(['none', 'before', 'after']),
    budgets: budgetsSchema,
    maxSteps: z.number(),
    subagents: z.object({ enabled: z.boolean(), max: z.number() }),
});

const harnessCompositionRefSchema = z.object({
    kind: z.string(),
    scope: z.string(),
    key: z.string(),
    version: z.number().nullable(),
});

const harnessCompositionIssueSchema = z.object({
    code: z.enum(['composition_cycle', 'composition_missing_base', 'composition_invalid_base']),
    message: z.string(),
    key: z.string().nullable(),
});

const harnessMigrationStepSchema = z.object({
    path: z.string(),
    before: z.unknown(),
    after: z.unknown(),
    reason: z.string(),
});

const harnessMigrationPlanSchema = z.object({
    ok: z.boolean(),
    spec: harnessSpecSchema.nullable(),
    steps: z.array(harnessMigrationStepSchema),
    legacyFields: z.array(z.string()),
    issues: z.array(z.string()),
});

const harnessHealthComponentSchema = z.object({
    id: z.enum(['lint', 'conformance', 'usage', 'canary', 'coverage']),
    label: z.string(),
    weight: z.number(),
    score: z.number(),
    reasons: z.array(z.string()),
});

const harnessHealthReportSchema = z.object({
    score: z.number(),
    grade: z.enum(['healthy', 'fair', 'at_risk', 'critical']),
    components: z.array(harnessHealthComponentSchema),
    reasons: z.array(z.string()),
    trend: z.object({ direction: z.enum(['up', 'down', 'flat']), delta: z.number(), points: z.array(z.number()) }),
});

const harnessHealthEntrySchema = z.object({
    document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
    health: harnessHealthReportSchema,
    lint: z.object({ ok: z.boolean(), errors: z.number(), warnings: z.number() }),
    /** Recorded usage, so the card can say “No runs yet” instead of implying a passing run. */
    usage: z.object({ jobs: z.number().int(), lastUsedAt: z.string().nullable() }),
});

/**
 * Harness Studio: validate, clone, move and preview stored harnesses without running a job.
 * Routes: /harness/*
 */
export const harnessContract = oc.tag('Harness').prefix('/harness').router({
    lint: oc
        .route({ method: 'POST', path: '/lint', summary: 'Lint a stored harness: tools, variables, budgets, completion and runtime features' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                knownTools: z.array(z.string()).optional(),
                knownMcpServers: z.array(z.string()).optional(),
                knownSkills: z.array(z.string()).optional(),
                knownKnowledgeSources: z.array(z.string()).optional(),
                knownProviders: z.array(z.string()).optional(),
                knownSubagentRoles: z.array(z.string()).optional(),
                readOnlyRoles: z.array(z.enum(['planner', 'explorer', 'implementer', 'verifier', 'reviewer', 'publisher', 'custom'])).optional(),
                writeTools: z.array(z.string()).optional(),
                runtime: harnessRuntimeCapabilitySchema.optional(),
            }),
        )
        .output(lintReportSchema),
    clone: oc
        .route({ method: 'POST', path: '/clone', summary: 'Copy a harness document to a new key or scope, refusing a collision' })
        .input(
            z.object({
                from: harnessDocumentRefSchema,
                to: z.object({
                    kind: z.string().trim().min(2).max(40).optional(),
                    scope: z.string().trim().min(1).max(200).default('global'),
                    key: z.string().trim().min(1).max(120),
                }),
                name: z.string().trim().min(1).max(120).optional(),
            }),
        )
        .output(z.object({ document: documentSchema })),
    export: oc
        .route({ method: 'GET', path: '/export', summary: 'Export a stored harness as JSON' })
        .input(harnessDocumentRefSchema)
        .output(z.object({ document: documentSchema })),
    import: oc
        .route({ method: 'POST', path: '/import', summary: 'Validate a harness JSON document and store it, refusing a collision by default' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).default('global'),
                key: z.string().trim().min(1).max(120),
                data: z.record(z.string(), z.unknown()),
                overwrite: z.boolean().default(false),
            }),
        )
        .output(z.object({ document: documentSchema, created: z.boolean() })),
    simulate: oc
        .route({ method: 'POST', path: '/simulate', summary: 'Compile a stored harness with sample variables and runtime, without creating a job' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                variables: z.record(z.string(), z.unknown()).optional(),
                layers: z.array(harnessLayerSchema).optional(),
                runtime: harnessRuntimeCapabilitySchema.optional(),
                requireCapabilities: z.boolean().optional(),
                models: z
                    .object({
                        default: z.string().trim().min(1).optional(),
                        byPhase: z.record(z.string(), z.string().trim().min(1)).optional(),
                        byRole: z.record(z.string(), z.string().trim().min(1)).optional(),
                    })
                    .optional(),
            }),
        )
        .output(z.object({ profile: z.unknown(), lint: lintReportSchema })),
    diff: oc
        .route({ method: 'POST', path: '/diff', summary: 'Compare two stored harness versions in plain language' })
        .input(z.object({ from: harnessDocumentRefSchema, to: harnessDocumentRefSchema }))
        .output(
            z.object({
                from: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                to: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                diff: specDiffSchema,
                summary: z.array(z.string()),
            }),
        ),
    conformance: oc
        .route({ method: 'POST', path: '/conformance', summary: 'Run a stored harness against recorded task samples, offline, and report regressions' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                /** Inline samples; when omitted, the stored harness-sample documents are read. */
                samples: z.array(recordedSampleSchema).optional(),
                /** Stored sample documents of kind `harness-sample` carrying `{ samples: [...] }`. */
                sampleDocuments: z
                    .array(z.object({ scope: z.string().trim().min(1), key: z.string().trim().min(1), version: z.number().int().positive().optional() }))
                    .optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                total: z.number(),
                passed: z.number(),
                failed: z.number(),
                score: z.number(),
                regressions: z.array(z.string()),
                results: z.array(sampleResultSchema),
                /** The trend point written for this run; null when it was not stored. */
                recorded: conformancePointSchema.nullable(),
            }),
        ),
    conformanceTrend: oc
        .route({ method: 'GET', path: '/conformance/trend', summary: 'Conformance score history for a stored harness, newest last, with the regression flag' })
        .input(harnessDocumentRefSchema)
        .output(z.object({ document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }), trend: conformanceTrendSchema })),
    dag: oc
        .route({ method: 'POST', path: '/dag', summary: 'Phase dependency graph for a stored harness: layers, edges, cycles and unreachable phases' })
        .input(z.object({ document: harnessDocumentRefSchema }))
        .output(z.object({ document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }), dag: dagSchema })),
    lintFixes: oc
        .route({ method: 'POST', path: '/lint-fixes', summary: 'Concrete patches for the fixable lint issues: completion contract, unknown tools, budgets, dangling references' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                knownTools: z.array(z.string()).optional(),
                knownMcpServers: z.array(z.string()).optional(),
                knownSkills: z.array(z.string()).optional(),
                knownKnowledgeSources: z.array(z.string()).optional(),
                knownProviders: z.array(z.string()).optional(),
                knownSubagentRoles: z.array(z.string()).optional(),
                readOnlyRoles: z.array(z.enum(HARNESS_PHASE_ROLES)).optional(),
                writeTools: z.array(z.string()).optional(),
                runtime: harnessRuntimeCapabilitySchema.optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                report: lintReportSchema,
                fixes: z.array(lintFixSchema),
                /** Issues that need a person: duplicate ids, missing prompts, unsafe grants… */
                manual: z.array(lintIssueSchema),
            }),
        ),
    applyLintFixes: oc
        .route({ method: 'POST', path: '/lint-fixes/apply', summary: 'Apply lint fixes to a stored harness, as a preview or as a new saved version' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                /** Omit to apply every current suggestion. */
                fixIds: z.array(z.string()).optional(),
                /** False returns the patched spec for a preview; true writes it as a new version. */
                save: z.boolean().default(false),
                knownTools: z.array(z.string()).optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                spec: harnessSpecSchema,
                applied: z.array(z.string()),
                skipped: z.array(z.string()),
                saved: z.boolean(),
                remaining: lintReportSchema,
            }),
        ),
    templates: oc
        .route({ method: 'GET', path: '/templates', summary: 'The harness template library: five ready-to-use harnesses with phases, prompts and tools' })
        .output(z.object({ templates: z.array(templateEntrySchema) })),
    inferVariables: oc
        .route({ method: 'POST', path: '/variables/infer', summary: 'Infer harness variables and types from a JSON sample and/or prompt placeholders' })
        .input(
            z.object({
                /** JSON text; parsed by the API so the UI can send a textarea as-is. */
                sample: z.string().max(50_000).optional(),
                prompt: z.string().max(50_000).optional(),
            }),
        )
        .output(variableInferenceSchema),
    estimate: oc
        .route({ method: 'POST', path: '/estimate', summary: 'Pre-run token and cost estimate per phase from prompt lengths, tools and budgets' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                variables: z.record(z.string(), z.unknown()).optional(),
                assumptions: costAssumptionsSchema.partial().optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                estimate: costEstimateSchema,
            }),
        ),
    importConfig: oc
        .route({ method: 'POST', path: '/import-config', summary: 'Parse AGENTS.md, CLAUDE.md or .cursor rules into a draft harness; never saves' })
        .input(
            z.object({
                files: z.array(z.object({ path: z.string().trim().min(1).max(300), content: z.string().max(200_000) })).min(1),
                id: z.string().trim().min(1).max(120).optional(),
                name: z.string().trim().min(1).max(200).optional(),
            }),
        )
        .output(
            z.object({
                draft: harnessSpecSchema,
                preview: z.string(),
                sources: z.array(z.object({ path: z.string(), kind: z.enum(['agents', 'claude', 'cursor']) })),
                warnings: z.array(z.string()),
            }),
        ),
    saveExperiment: oc
        .route({ method: 'POST', path: '/experiments', summary: 'Create or replace a harness A/B experiment: control, candidate, split and guardrails' })
        .input(z.object({ scope: z.string().trim().min(1).max(200), key: z.string().trim().min(1).max(120), config: harnessExperimentConfigSchema }))
        .output(z.object({ document: documentSchema })),
    assignExperiment: oc
        .route({ method: 'POST', path: '/experiments/assign', summary: 'Deterministically assign job ids to the control or candidate harness version' })
        .input(
            z.object({
                experiment: harnessExperimentRefInputSchema,
                jobIds: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
            }),
        )
        .output(
            z.object({
                experiment: harnessExperimentRefInputSchema,
                percentage: z.number(),
                assignments: z.array(harnessExperimentAssignmentSchema),
            }),
        ),
    recordExperiment: oc
        .route({ method: 'POST', path: '/experiments/record', summary: 'Record one job outcome against the arm its id deterministically lands on' })
        .input(z.object({ experiment: harnessExperimentRefInputSchema, outcome: harnessExperimentOutcomeInputSchema }))
        .output(
            z.object({
                experiment: harnessExperimentRefInputSchema,
                assignment: harnessExperimentAssignmentSchema,
                outcome: harnessExperimentOutcomeSchema.extend({ variant: z.enum(['a', 'b']) }),
                recorded: z.number().int(),
            }),
        ),
    experimentReport: oc
        .route({ method: 'POST', path: '/experiments/report', summary: 'Compare both arms on success, duration, cost and eval score; check guardrails and pick a winner' })
        .input(z.object({ experiment: harnessExperimentRefInputSchema }))
        .output(harnessExperimentReportSchema),
    outputContract: oc
        .route({ method: 'POST', path: '/output-contract', summary: 'Build an output contract and JSON Schema from visual fields, with a sample payload and optional validation' })
        .input(
            z.object({
                fields: z.array(harnessContractFieldSchema).max(100).default([]),
                format: z.enum(HARNESS_OUTPUT_FORMATS).default('json'),
                /** A pasted payload to validate against the generated contract. */
                sample: z.string().max(50_000).optional(),
            }),
        )
        .output(harnessOutputContractBuildSchema),
    promptDiff: oc
        .route({ method: 'POST', path: '/prompt-diff', summary: 'Render two prompts, or two stored phases, with chosen variables and diff them line by line and word by word' })
        .input(
            z.object({
                from: harnessPromptSourceSchema,
                to: harnessPromptSourceSchema,
                variables: z.record(z.string(), z.unknown()).optional(),
            }),
        )
        .output(harnessPromptDiffSchema),
    hookLibrary: oc
        .route({ method: 'GET', path: '/hooks', summary: 'List the reusable named hook commands stored in a scope, with their safety review' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).default('global') }))
        .output(z.object({ hooks: z.array(harnessHookLibraryItemSchema) })),
    saveHook: oc
        .route({ method: 'POST', path: '/hooks', summary: 'Store a named hook command; unsafe commands are kept but flagged and cannot be attached' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).default('global'),
                key: z.string().trim().min(1).max(120),
                entry: harnessHookLibraryEntrySchema,
            }),
        )
        .output(z.object({ document: documentSchema, item: harnessHookLibraryItemSchema })),
    attachHooks: oc
        .route({ method: 'POST', path: '/hooks/attach', summary: 'Attach library hooks to one phase; refuses unsafe commands unless they are fixed first' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                phaseId: z.string().trim().min(1).max(64),
                hooks: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
                save: z.boolean().default(false),
            }),
        )
        .output(harnessHookAttachSchema),
    capabilityRequirements: oc
        .route({ method: 'POST', path: '/capability-requirements', summary: 'MCP, skills, knowledge, models and tools every harness needs, what satisfies them, and install hints by role' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).default('global'),
                keys: z.array(z.string().trim().min(1).max(120)).optional(),
                inventory: harnessCapabilityInventorySchema.optional(),
            }),
        )
        .output(harnessCapabilityReportSchema),
    recordUsage: oc
        .route({ method: 'POST', path: '/usage/record', summary: 'Record one harness run so the usage audit can aggregate success, duration and cost' })
        .input(harnessRunRecordSchema)
        .output(z.object({ document: documentSchema, record: harnessRunRecordSchema })),
    usage: oc
        .route({ method: 'GET', path: '/usage', summary: 'Per project and harness job counts, success, median duration and cost, and last use' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional() }))
        .output(harnessUsageReportSchema),
    usageCsv: oc
        .route({ method: 'GET', path: '/usage/csv', summary: 'The usage audit as CSV, one row per project and harness' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional() }))
        .output(z.object({ csv: z.string() })),
    composition: oc
        .route({ method: 'POST', path: '/composition', summary: 'Resolve an extends chain: base documents, overridden fields, merged spec and lint' })
        .input(z.object({ document: harnessDocumentRefSchema }))
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                base: harnessCompositionRefSchema.nullable(),
                chain: z.array(harnessCompositionRefSchema),
                spec: harnessSpecSchema,
                overriddenFields: z.array(z.string()),
                inheritedFields: z.array(z.string()),
                issues: z.array(harnessCompositionIssueSchema),
                ok: z.boolean(),
                lint: lintReportSchema,
            }),
        ),
    presets: oc
        .route({ method: 'GET', path: '/presets', summary: 'The Safe, Balanced and Autonomous policy bundles: tools, approvals, budgets and phase rules' })
        .output(z.object({ presets: z.array(harnessPolicyPresetSchema) })),
    applyPreset: oc
        .route({ method: 'POST', path: '/presets/apply', summary: 'Apply a policy preset to a stored harness, previewing the diff and lint or saving a new version' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                preset: z.enum(HARNESS_POLICY_PRESET_IDS),
                save: z.boolean().default(false),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                spec: harnessSpecSchema,
                preset: harnessPolicyPresetSchema,
                changes: z.array(z.string()),
                diff: specDiffSchema,
                lint: lintReportSchema,
                saved: z.boolean(),
            }),
        ),
    migrationPlan: oc
        .route({ method: 'POST', path: '/migration/plan', summary: 'Detect legacy and missing harness fields and propose the deterministic migration' })
        .input(z.object({ document: harnessDocumentRefSchema }))
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                migration: harnessMigrationPlanSchema,
            }),
        ),
    migrationApply: oc
        .route({ method: 'POST', path: '/migration/apply', summary: 'Preview or save the migrated harness as a new version, with diff and lint' })
        .input(z.object({ document: harnessDocumentRefSchema, save: z.boolean().default(false) }))
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                spec: harnessSpecSchema,
                diff: specDiffSchema.nullable(),
                lint: lintReportSchema,
                applied: z.array(z.string()),
                saved: z.boolean(),
            }),
        ),
    health: oc
        .route({ method: 'POST', path: '/health', summary: 'Weighted harness health over lint, eval/conformance, usage, canary and coverage, with reasons and trend' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200),
                keys: z.array(z.string().trim().min(1).max(120)).optional(),
                knownTools: z.array(z.string()).optional(),
                runtime: harnessRuntimeCapabilitySchema.optional(),
            }),
        )
        .output(z.object({ scope: z.string(), harnesses: z.array(harnessHealthEntrySchema), average: z.number() })),
    editPrompt: oc
        .route({ method: 'POST', path: '/editor/prompt', summary: 'Edit one phase prompt with variable lint, autocomplete suggestions and a rendered preview; optionally save a new version' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                phaseId: z.string().trim().min(1).max(64),
                prompt: z.string().max(20_000),
                variables: z.record(z.string(), z.unknown()).optional(),
                save: z.boolean().default(false),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                phaseId: z.string(),
                spec: harnessSpecSchema,
                issues: z.array(harnessPromptIssueSchema),
                suggestions: z.array(harnessPromptSuggestionSchema),
                preview: harnessPromptPreviewSchema,
                diff: specDiffSchema.nullable(),
                lint: lintReportSchema,
                saved: z.boolean(),
            }),
        ),
    simulateCosts: oc
        .route({ method: 'POST', path: '/cost-simulator', summary: 'Compare configured model prices and historical medians: per-phase cost and time per model, with deltas' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                models: z.array(harnessModelPriceSchema).min(1).max(20),
                variables: z.record(z.string(), z.unknown()).optional(),
                history: harnessCostSimulationSchema.shape.history.optional(),
                assumptions: costAssumptionsSchema.partial().optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                simulation: harnessCostSimulationSchema,
            }),
        ),
    rollout: oc
        .route({ method: 'GET', path: '/rollout', summary: 'The staged rollout plan for one project harness: stages, current share, state and history, plus what the executor enforces' })
        .input(z.object({ scope: z.string().trim().min(1).max(200), key: z.string().trim().min(1).max(120) }))
        .output(z.object({ plan: harnessRolloutPlanSchema.nullable(), enforcement: harnessRolloutEnforcementSchema })),
    saveRollout: oc
        .route({ method: 'POST', path: '/rollout', summary: 'Create or replace a staged rollout plan (5%, 25%, 100% by default) for one project harness' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200),
                key: z.string().trim().min(1).max(120),
                targetVersion: z.number().int().positive().nullable().optional(),
                stages: z.array(z.number().positive().max(100)).min(1).max(10).optional(),
                policy: z
                    .object({
                        minSamples: z.number().int().positive().optional(),
                        maxFailureRate: z.number().min(0).max(1).optional(),
                        fallbackOnRefusal: z.boolean().optional(),
                    })
                    .optional(),
            }),
        )
        .output(z.object({ plan: harnessRolloutPlanSchema })),
    evaluateRollout: oc
        .route({ method: 'POST', path: '/rollout/evaluate', summary: 'Advance, hold or fall back a rollout from run outcomes; refusals fail over immediately' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200),
                key: z.string().trim().min(1).max(120),
                /** Omit to use the stored harness-run records for this project and harness. */
                outcomes: z.array(harnessRolloutOutcomeSchema).optional(),
                apply: z.boolean().default(true),
            }),
        )
        .output(z.object({ plan: harnessRolloutPlanSchema, decision: harnessRolloutDecisionSchema })),
    explain: oc
        .route({ method: 'POST', path: '/explain', summary: 'Deterministic plain-language summary: phases, tools, budgets, checks, capabilities and risky grants' })
        .input(z.object({ document: harnessDocumentRefSchema }))
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                explanation: harnessExplanationSchema,
            }),
        ),
    snippets: oc
        .route({ method: 'GET', path: '/snippets', summary: 'Reusable phase snippets stored in a scope, with placeholders, source and version' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).default('global') }))
        .output(z.object({ snippets: z.array(z.object({ key: z.string(), version: z.number(), snippet: harnessPhaseSnippetSchema })) })),
    saveSnippet: oc
        .route({ method: 'POST', path: '/snippets', summary: 'Save a phase from a stored harness, or an inline phase, as a reusable versioned snippet' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).default('global'),
                key: z.string().trim().min(1).max(120),
                name: z.string().trim().min(1).max(120).optional(),
                description: z.string().trim().max(2000).optional(),
                /** Copy the phase from this stored harness. */
                document: harnessDocumentRefSchema.optional(),
                phaseId: z.string().trim().min(1).max(64).optional(),
                /** Inline phase, when it is not copied from a stored harness. */
                phase: harnessPhaseSchema.optional(),
            }),
        )
        .output(z.object({ document: documentSchema, entry: z.object({ key: z.string(), version: z.number(), snippet: harnessPhaseSnippetSchema }) })),
    insertSnippet: oc
        .route({ method: 'POST', path: '/snippets/insert', summary: 'Insert a stored snippet into a harness, bringing its variables; preview or save a new version' })
        .input(
            z.object({
                document: harnessDocumentRefSchema,
                snippet: z.object({
                    scope: z.string().trim().min(1).max(200),
                    key: z.string().trim().min(1).max(120),
                    version: z.number().int().positive().optional(),
                }),
                phaseId: z.string().trim().min(1).max(64).optional(),
                name: z.string().trim().min(1).max(120).optional(),
                before: z.string().trim().min(1).max(64).optional(),
                save: z.boolean().default(false),
            }),
        )
        .output(
            z.object({
                document: z.object({ kind: z.string(), scope: z.string(), key: z.string(), version: z.number() }),
                spec: harnessSpecSchema,
                phaseId: z.string(),
                addedVariables: z.array(z.string()),
                warnings: z.array(z.string()),
                diff: specDiffSchema.nullable(),
                lint: lintReportSchema,
                saved: z.boolean(),
            }),
        ),
    scorecards: oc
        .route({ method: 'POST', path: '/scorecards', summary: 'Cross-project harness scorecards: success, cost, latency and health, ranked on one scale' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional() }))
        .output(harnessScorecardsSchema),
    scorecardsCsv: oc
        .route({ method: 'GET', path: '/scorecards/csv', summary: 'The cross-project harness scorecards as CSV' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional() }))
        .output(z.object({ csv: z.string() })),
});

export type HarnessContract = typeof harnessContract;
/** Parse a raw object as a harness spec; exported so callers can validate before importing. */
export const parseHarnessSpec = (data: unknown) => harnessSpecSchema.safeParse(data);
