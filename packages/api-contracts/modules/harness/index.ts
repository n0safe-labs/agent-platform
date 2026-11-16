import { oc } from '@orpc/contract';
import { z } from 'zod';
import { documentSchema } from '../documents';
import { harnessRuntimeCapabilitySchema } from './capabilities';
import { harnessLayerSchema, harnessOutputContractSchema, harnessSpecSchema } from './spec';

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

/** Names used by the studio integration. */
export { diffHarnessSpecs as diffHarnessVersions } from './versions';
export { checkHarnessCapabilities as checkCapabilities } from './capabilities';

const harnessDocumentRefSchema = z.object({
    kind: z.string().trim().min(2).max(40).default('harness'),
    scope: z.string().trim().min(1).max(200).default('global'),
    key: z.string().trim().min(1).max(120),
    version: z.coerce.number().int().min(1).optional(),
});

const lintIssueSchema = z.object({
    code: z.enum([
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
    ]),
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
});

export type HarnessContract = typeof harnessContract;
/** Parse a raw object as a harness spec; exported so callers can validate before importing. */
export const parseHarnessSpec = (data: unknown) => harnessSpecSchema.safeParse(data);
