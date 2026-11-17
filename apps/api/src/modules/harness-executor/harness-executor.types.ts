import type {
    HarnessAbAssignment,
    HarnessAbVariant,
    HarnessApprovalKind,
    HarnessBudgets,
    HarnessCanaryAssignment,
    HarnessCapabilityInventoryInput,
    HarnessCompletionCheck,
    HarnessComposition,
    HarnessCompositionIssue,
    HarnessCompositionRef,
    HarnessConditionScope,
    HarnessConformanceRunPoint,
    HarnessConformanceTrend,
    HarnessContractFieldInput,
    HarnessCostAssumptions,
    HarnessCostEstimate,
    HarnessDag,
    HarnessEnvironmentResolution,
    HarnessEnvironmentService,
    HarnessExperimentConfigInput,
    HarnessExperimentOutcomeInput,
    HarnessHook,
    HarnessHookLibraryEntryInput,
    HarnessHealthReport,
    HarnessLayer,
    HarnessLayerSpec,
    HarnessLintFix,
    HarnessLintIssue,
    HarnessMigrationPlan,
    HarnessOutputContract,
    HarnessOutputFormat,
    HarnessPhaseRole,
    HarnessPolicyPreset,
    HarnessPolicyPresetId,
    HarnessRecordedSample,
    HarnessRecordedSampleResult,
    HarnessResolvedCapabilities,
    HarnessRolloutAdmission,
    HarnessRunRecordInput,
    HarnessRuntimeCapabilityInput,
    HarnessSpec,
    HarnessSpecDiff,
    HarnessStopCondition,
    HarnessToolApprovalEntry,
    HarnessVariableValues,
    MissingHarnessCapability,
} from '@agent-platform/api-contracts';

/** The provider/model a harness routes a run to. */
export type HarnessModelCapability = NonNullable<HarnessResolvedCapabilities['model']>;

/** Where a harness document lives. `kind` defaults to `harness`. */
export interface HarnessDocumentRef {
    kind?: string;
    scope: string;
    key: string;
    /** Pin the document to this version instead of reading the current one. */
    version?: number;
}

export interface ResolvedHarnessDocument {
    kind: string;
    scope: string;
    key: string;
    version: number;
}

export interface HarnessAbOptions {
    /** Share of job ids routed to variant `b`, 0..100. Defaults to the document's `metadata.abPercentage`, then 50 when a `b` exists. */
    percentage?: number;
    /** Variant `a`. Defaults to the requested document. */
    a?: HarnessDocumentRef;
    /** Variant `b`. Defaults to `metadata.abKey` / `metadata.abVersion` in the requested document's scope. */
    b?: HarnessDocumentRef;
}

export interface HarnessCanaryOptions {
    /** Share of job ids sent to the canary document; defaults to the control document's `metadata.canaryPercentage`. */
    percentage?: number;
    /** Canary document; defaults to `metadata.canaryKey` / `metadata.canaryVersion` in the control document's scope. */
    document?: HarnessDocumentRef;
}

export interface HarnessPhaseModelRoutingInput {
    default?: string;
    byPhase?: Record<string, string>;
    byRole?: Record<string, string>;
}

export interface HarnessExecutorRequest {
    document: HarnessDocumentRef;
    /** Subject for A/B routing. The same job id always lands on the same variant. */
    jobId?: string;
    variables?: Record<string, unknown>;
    /** Values a phase `when` expression reads: checks, outputs, context and variables. */
    conditionContext?: HarnessConditionScope;
    /** Extra patches merged over the stored document, org < project < repository. */
    layers?: HarnessLayerSpec[];
    /** What the worker declares it can do; absence skips capability negotiation. */
    runtime?: HarnessRuntimeCapabilityInput;
    /** Refuse when required capabilities are missing. Defaults true. */
    requireCapabilities?: boolean;
    /** Extra capability aliases: capability -> names the runtime may offer instead. */
    substitutes?: Record<string, readonly string[]>;
    /** Per-phase model routing; overrides `metadata.modelRouting`. */
    models?: HarnessPhaseModelRoutingInput;
    ab?: HarnessAbOptions;
    /** Deterministic canary lane; a refusing canary falls back to the control document. */
    canary?: HarnessCanaryOptions;
    /** Services the project already registered; absence means dependencies are not negotiated. */
    environmentServices?: HarnessEnvironmentService[];
}

export type HarnessCapabilityKind = 'feature' | 'tool' | 'provider';

export interface HarnessCapabilityGap {
    /** The requirement as written in the spec. */
    capability: string;
    kind: HarnessCapabilityKind;
    name: string;
    reason: string;
    /** Alternatives this runtime actually declares, so a caller can act on them. */
    substitutes: string[];
    /** Alternatives known to be close, declared or not. */
    alternatives: string[];
}

export interface HarnessPhaseGate {
    phaseId: string;
    /** Position in the resolved execution order (dependencies first). */
    order: number;
    requires: string[];
    /** Ids listed in `requires` that the harness does not define. */
    unknownRequires: string[];
    approval: HarnessApprovalKind;
}

export interface HarnessExecutionPhase {
    id: string;
    name: string;
    role: HarnessPhaseRole;
    systemPrompt: string;
    prompt: string;
    toolAllowlist: string[];
    toolDenylist: string[];
    budgets: HarnessBudgets;
    outputContract: HarnessOutputContract;
    stopConditions: HarnessStopCondition[];
    approval: HarnessApprovalKind;
    /** Hook library commands attached to this phase. */
    hooks: HarnessHook[];
    /** Model for this phase, from routing; null means the job default applies. */
    model: string | null;
    /** Provider/model/temperature for this phase, resolved from the phase, harness routing and request. */
    modelConfig: HarnessModelCapability | null;
    /** Approval matrix for the tools this phase may use. */
    approvals: HarnessToolApprovalEntry[];
    /** The `when` expression as declared; empty means "always run". */
    when: string;
    /** True when the condition evaluated false for this job. The worker skips it. */
    skipped: boolean;
    skipReason: string | null;
    /** MCP, skills and knowledge this phase gets after merging its narrowing over the harness level. */
    capabilities: Pick<HarnessResolvedCapabilities, 'mcp' | 'skills' | 'knowledge'>;
    gate: HarnessPhaseGate;
}

export interface HarnessModelRouting {
    default: string | null;
    byPhase: Record<string, string>;
    byRole: Record<string, string>;
}

export interface HarnessExecutionRefusal {
    reasons: string[];
    missingVariables: string[];
    invalidVariables: string[];
    unresolvedPlaceholders: string[];
    missingCapabilities: string[];
}

export interface HarnessExecutionProfile {
    ok: boolean;
    specId: string;
    specVersion: string;
    /** The version that was actually read (pinned or current), after A/B routing. */
    document: ResolvedHarnessDocument;
    /** Null when no A/B variant is configured, or when routing was skipped. */
    ab: HarnessAbAssignment | null;
    variant: HarnessAbVariant;
    /** Canary lane and fallback reason; null when no canary is configured. */
    canary: (HarnessCanaryAssignment & { fallbackReason?: string }) | null;
    /** Which version the staged rollout sent this job to; null when no plan is stored or the job has no id. */
    rollout: HarnessRolloutAdmission | null;
    /** Pre/post tool hooks the worker may run (opt-in there). */
    hooks: HarnessHook[];
    /** Environment services attached, to start, or missing. */
    environments: HarnessEnvironmentResolution | null;
    /** Every tool-level approval the harness declares. */
    approvals: HarnessToolApprovalEntry[];
    layers: HarnessLayer[];
    variables: HarnessVariableValues;
    systemPrompt: string;
    phases: HarnessExecutionPhase[];
    toolAllowlist: string[];
    budgets: HarnessBudgets;
    completionChecks: HarnessCompletionCheck[];
    gates: HarnessPhaseGate[];
    /** MCP, skills, knowledge, sub-agents and model the run is wired with. */
    capabilities: HarnessResolvedCapabilities;
    modelRouting?: HarnessModelRouting;
    warnings: string[];
    missingCapabilities: HarnessCapabilityGap[];
    /** Null when the harness can run; populated with every blocking reason otherwise. */
    refusal: HarnessExecutionRefusal | null;
}

export interface HarnessJobContext {
    jobId?: string;
    task?: string;
    repositoryFullName?: string;
    eventKind?: string;
    projectInstructions?: string;
}

export interface HarnessJobCompletionContract {
    checks: HarnessCompletionCheck[];
    requiredPhases: string[];
    requiredOutputs: string[];
    criteria: string[];
    verifyCommand: string;
}

export interface HarnessLintRequest {
    document: HarnessDocumentRef;
    knownTools?: string[];
    knownMcpServers?: string[];
    knownSkills?: string[];
    knownKnowledgeSources?: string[];
    knownProviders?: string[];
    knownSubagentRoles?: string[];
    readOnlyRoles?: HarnessPhaseRole[];
    writeTools?: string[];
    runtime?: HarnessRuntimeCapabilityInput;
}

export interface HarnessLintReport {
    document: ResolvedHarnessDocument;
    ok: boolean;
    issues: HarnessLintIssue[];
    errors: HarnessLintIssue[];
    warnings: HarnessLintIssue[];
    /** The capabilities the document resolves to (independent of the runtime negotiation below). */
    resolvedCapabilities: HarnessResolvedCapabilities;
    capabilities: {
        required: string[];
        checked: boolean;
        satisfied: string[];
        missing: MissingHarnessCapability[];
    };
}

export interface HarnessCloneRequest {
    from: HarnessDocumentRef;
    to: { kind?: string; scope: string; key: string };
    name?: string;
}

export interface HarnessImportRequest {
    scope: string;
    key: string;
    data: Record<string, unknown>;
    overwrite?: boolean;
}

export interface HarnessDiffReport {
    from: ResolvedHarnessDocument;
    to: ResolvedHarnessDocument;
    diff: HarnessSpecDiff;
    summary: string[];
}

export interface HarnessConformanceRequest {
    document: HarnessDocumentRef;
    samples?: HarnessRecordedSample[];
    sampleDocuments?: Array<{ scope: string; key: string; version?: number }>;
}

export interface HarnessLintFixReport {
    document: ResolvedHarnessDocument;
    report: HarnessLintReport;
    fixes: HarnessLintFix[];
    manual: HarnessLintIssue[];
}

export interface HarnessLintFixApplyRequest {
    document: HarnessDocumentRef;
    /** Omit to apply every current suggestion. */
    fixIds?: string[];
    /** True writes the patched spec as a new version; false only previews it. */
    save?: boolean;
    knownTools?: string[];
}

export interface HarnessLintFixApplyResult {
    document: ResolvedHarnessDocument;
    spec: HarnessSpec;
    applied: string[];
    skipped: string[];
    saved: boolean;
    remaining: HarnessLintReport;
}

export interface HarnessDagReport {
    document: ResolvedHarnessDocument;
    dag: HarnessDag;
}

export interface HarnessVariableInferenceRequest {
    sample?: string;
    prompt?: string;
}

export interface HarnessEstimateRequest {
    document: HarnessDocumentRef;
    variables?: Record<string, unknown>;
    assumptions?: Partial<HarnessCostAssumptions>;
}

export interface HarnessEstimateReport {
    document: ResolvedHarnessDocument;
    estimate: HarnessCostEstimate;
}

export interface HarnessConformanceTrendReport {
    document: ResolvedHarnessDocument;
    trend: HarnessConformanceTrend;
}

export interface HarnessConformanceReport {
    document: ResolvedHarnessDocument;
    total: number;
    passed: number;
    failed: number;
    score: number;
    regressions: string[];
    results: HarnessRecordedSampleResult[];
    /** The trend point written for this run; null when it was not stored. */
    recorded: HarnessConformanceRunPoint | null;
}

export interface HarnessConfigFile {
    path: string;
    content: string;
}

export interface HarnessConfigImportRequest {
    files: HarnessConfigFile[];
    id?: string;
    name?: string;
}

export interface HarnessExperimentRef {
    scope: string;
    key: string;
}

export interface HarnessExperimentSaveRequest {
    scope: string;
    key: string;
    config: HarnessExperimentConfigInput;
}

export interface HarnessExperimentAssignRequest {
    experiment: HarnessExperimentRef;
    jobIds: string[];
}

export interface HarnessExperimentRecordRequest {
    experiment: HarnessExperimentRef;
    outcome: HarnessExperimentOutcomeInput;
}

export interface HarnessOutputContractRequest {
    fields: HarnessContractFieldInput[];
    format?: HarnessOutputFormat;
    sample?: string;
}

export interface HarnessPromptSourceRequest {
    text?: string;
    document?: HarnessDocumentRef;
    phaseId?: string;
}

export interface HarnessPromptDiffRequest {
    from: HarnessPromptSourceRequest;
    to: HarnessPromptSourceRequest;
    variables?: Record<string, unknown>;
}

export interface HarnessHookSaveRequest {
    scope: string;
    key: string;
    entry: HarnessHookLibraryEntryInput;
}

export interface HarnessHookAttachRequest {
    document: HarnessDocumentRef;
    phaseId: string;
    hooks: string[];
    save?: boolean;
}

export interface HarnessCapabilityReportRequest {
    scope: string;
    keys?: string[];
    inventory?: HarnessCapabilityInventoryInput;
}

export type HarnessUsageRecordRequest = HarnessRunRecordInput;

// ------------------------------------------------------------------ composition, presets, migration, health

export interface HarnessCompositionReport {
    document: ResolvedHarnessDocument;
    /** The immediate base, when one was declared and read. */
    base: HarnessCompositionRef | null;
    /** Oldest base first, the composed document last. */
    chain: HarnessCompositionRef[];
    spec: HarnessSpec;
    overriddenFields: string[];
    inheritedFields: string[];
    issues: HarnessCompositionIssue[];
    ok: boolean;
    lint: HarnessLintReport;
}

/** The pure composition result plus the base pointer. */
export type HarnessResolvedComposition = Pick<HarnessComposition, 'chain' | 'spec' | 'overriddenFields' | 'inheritedFields' | 'issues' | 'ok'>;

export interface HarnessPresetApplyRequest {
    document: HarnessDocumentRef;
    preset: HarnessPolicyPresetId;
    save?: boolean;
    knownTools?: string[];
}

export interface HarnessPresetApplyResult {
    document: ResolvedHarnessDocument;
    spec: HarnessSpec;
    preset: HarnessPolicyPreset;
    changes: string[];
    diff: HarnessSpecDiff;
    lint: HarnessLintReport;
    saved: boolean;
}

export interface HarnessMigrationPlanReport {
    document: ResolvedHarnessDocument;
    migration: HarnessMigrationPlan;
}

export interface HarnessMigrationApplyRequest {
    document: HarnessDocumentRef;
    save?: boolean;
    knownTools?: string[];
}

export interface HarnessMigrationApplyResult {
    document: ResolvedHarnessDocument;
    spec: HarnessSpec;
    /** Null when the stored document was too malformed to diff. */
    diff: HarnessSpecDiff | null;
    lint: HarnessLintReport;
    applied: string[];
    saved: boolean;
}

export interface HarnessHealthRequest {
    scope: string;
    keys?: string[];
    knownTools?: string[];
    runtime?: HarnessRuntimeCapabilityInput;
}

export interface HarnessHealthEntry {
    document: ResolvedHarnessDocument;
    health: HarnessHealthReport;
    lint: { ok: boolean; errors: number; warnings: number };
    usage: { jobs: number; lastUsedAt: string | null };
}

export interface HarnessHealthResponse {
    scope: string;
    harnesses: HarnessHealthEntry[];
    average: number;
}
