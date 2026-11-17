import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
    HARNESS_EXPERIMENT_KIND,
    HARNESS_HOOK_LIBRARY_KIND,
    HARNESS_POLICY_PRESETS,
    HARNESS_ROLLOUT_KIND,
    HARNESS_ROLLOUT_STAGES,
    HARNESS_SNIPPET_KIND,
    HARNESS_USAGE_KIND,
    appendHarnessRunRecord,
    applyHarnessLintFixes,
    applyHarnessPolicyPreset,
    applyHarnessPromptDraft,
    applyHarnessRolloutDecision,
    assignHarnessAb,
    assignHarnessCanary,
    assignHarnessExperiment,
    assignStoredOutcome,
    appendConformancePoint,
    buildHarnessCapabilityReport,
    buildHarnessConformanceTrend,
    buildHarnessDag,
    buildHarnessOutputContract,
    buildHarnessScorecards,
    checkHarnessCapabilities,
    compileHarness,
    composeHarnessPatches,
    compositionKey,
    defaultHarnessRolloutPlan,
    diffHarnessPrompts,
    diffHarnessSpecs,
    estimateHarnessCost,
    evaluateHarnessCondition,
    evaluateHarnessRollout,
    explainHarnessSpec,
    explicitHarnessPatch,
    extendsOf,
    HARNESS_CONFORMANCE_KIND,
    harnessApprovalMatrix,
    harnessContractFieldSchema,
    harnessExperimentOutcomeInputSchema,
    harnessExperimentOutcomeSchema,
    harnessHookLibraryEntrySchema,
    harnessHookSchema,
    harnessPhaseSnippetSchema,
    harnessPromptSuggestions,
    harnessRolloutAdmission,
    harnessRolloutEnforcement,
    harnessRolloutPlanSchema,
    harnessRunRecordSchema,
    harnessScorecardsCsv,
    harnessSpecSchema,
    harnessTemplateList,
    harnessUsageCsv,
    importHarnessConfig,
    inferHarnessVariables,
    insertHarnessSnippet,
    lintHarness,
    lintHarnessHookCommand,
    lintHarnessPrompt,
    mergeHarnessLayers,
    parseConformancePoints,
    parseHarnessExperimentConfig,
    phaseCapabilityConflicts,
    phaseToSnippet,
    planHarnessMigration,
    planPhaseCapabilities,
    previewHarnessPromptDraft,
    promptSide,
    renderHarnessPrompt,
    resolveEnvironmentDependencies,
    resolveHarnessCapabilities,
    resolveHarnessVariables,
    runHarnessSampleSuite,
    scoreHarnessHealth,
    simulateHarnessCosts,
    suggestHarnessLintFixes,
    summarizeHarnessExperiment,
    summarizeHarnessUsage,
    unfixableHarnessLintIssues,
    type HarnessCompileDiagnostic,
    type HarnessCompositionIssue,
    type HarnessCompositionRef,
    type HarnessConformanceRunPoint,
    type HarnessExperimentConfig,
    type HarnessExperimentOutcome,
    type HarnessExperimentReport,
    type HarnessExperimentStoredOutcome,
    type HarnessHook,
    type HarnessHookLibraryItem,
    type HarnessLayer,
    type HarnessLayerSpec,
    type HarnessLintOptions,
    type HarnessOutputContractBuild,
    type HarnessPhase,
    type HarnessPolicyPreset,
    type HarnessPromptDiff,
    type HarnessPromptSide,
    type HarnessRecordedSample,
    type HarnessRolloutAdmission,
    type HarnessRolloutEnforcement,
    type HarnessRolloutPlan,
    type HarnessRunRecord,
    type HarnessRuntimeCapabilityInput,
    type HarnessPhaseSnippet,
    type HarnessSpec,
    type HarnessSpecDiff,
    type HarnessSpecPatch,
    type HarnessTemplateEntry,
    type HarnessUsageReport,
    type HarnessVariableInferenceResult,
} from '@agent-platform/api-contracts';
import { z } from 'zod';
import { DocumentsService, type DocumentView } from '@/modules/documents/documents.service';
import type {
    HarnessCapabilityGap,
    HarnessCapabilityKind,
    HarnessCapabilityReportRequest,
    HarnessCloneRequest,
    HarnessCompositionReport,
    HarnessConformanceReport,
    HarnessConformanceRequest,
    HarnessConformanceTrendReport,
    HarnessConfigImportRequest,
    HarnessDagReport,
    HarnessDiffReport,
    HarnessDocumentRef,
    HarnessEstimateReport,
    HarnessEstimateRequest,
    HarnessExecutionPhase,
    HarnessExecutionProfile,
    HarnessExecutionRefusal,
    HarnessExecutorRequest,
    HarnessExperimentAssignRequest,
    HarnessExperimentRecordRequest,
    HarnessExperimentRef,
    HarnessExperimentSaveRequest,
    HarnessHealthEntry,
    HarnessHealthRequest,
    HarnessHealthResponse,
    HarnessHookAttachRequest,
    HarnessHookSaveRequest,
    HarnessImportRequest,
    HarnessJobCompletionContract,
    HarnessJobContext,
    HarnessLintFixApplyRequest,
    HarnessLintFixApplyResult,
    HarnessLintFixReport,
    HarnessLintReport,
    HarnessLintRequest,
    HarnessMigrationApplyRequest,
    HarnessMigrationApplyResult,
    HarnessMigrationPlanReport,
    HarnessModelCapability,
    HarnessModelRouting,
    HarnessOutputContractRequest,
    HarnessPhaseModelRoutingInput,
    HarnessPresetApplyRequest,
    HarnessPresetApplyResult,
    HarnessPromptDiffRequest,
    HarnessPromptSourceRequest,
    HarnessResolvedComposition,
    HarnessUsageRecordRequest,
    HarnessVariableInferenceRequest,
} from './harness-executor.types';

const modelRoutingSchema = z.object({
    default: z.string().trim().min(1).optional(),
    byPhase: z.record(z.string(), z.string().trim().min(1)).optional(),
    byRole: z.record(z.string(), z.string().trim().min(1)).optional(),
});

const abMetadataSchema = z.object({
    abPercentage: z.number().optional(),
    abKey: z.string().trim().min(1).optional(),
    abVersion: z.number().int().positive().optional(),
    canaryPercentage: z.number().optional(),
    canaryKey: z.string().trim().min(1).optional(),
    canaryVersion: z.number().int().positive().optional(),
});

/** Close-enough capabilities worth offering when the runtime lacks the declared one. */
const DEFAULT_CAPABILITY_SUBSTITUTES: Record<string, readonly string[]> = {
    'feature:sandbox': ['feature:container', 'feature:isolation'],
    'feature:streaming': ['feature:sse', 'feature:websocket'],
    'feature:websocket': ['feature:sse'],
    'feature:vision': ['feature:image'],
    'tool:apply_patch': ['tool:replace_in_file', 'tool:write_file'],
    'tool:read': ['tool:read_file'],
    'provider:openai': ['provider:openrouter', 'provider:9router'],
    'provider:anthropic': ['provider:openrouter'],
};

interface ResolvedAbConfig {
    percentage: number;
    b: HarnessDocumentRef | null;
}

interface PhaseOrdering {
    gates: Map<string, { order: number; unknownRequires: string[] }>;
}

const kindOf = (ref: HarnessDocumentRef): string => ref.kind?.trim() || 'harness';

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function metadataOf(data: Record<string, unknown>): Record<string, unknown> {
    const metadata = data.metadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
}

function parseSpec(data: Record<string, unknown>): HarnessSpec {
    const parsed = harnessSpecSchema.safeParse(data);
    if (!parsed.success) {
        const issues = parsed.error.issues
            .slice(0, 6)
            .map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`)
            .join('; ');
        throw new BadRequestException(`Invalid harness document: ${issues}`);
    }
    return parsed.data;
}

function mergeSpec(
    spec: HarnessSpec,
    layers: readonly HarnessLayerSpec[] | undefined,
): { spec: HarnessSpec; layers: HarnessLayer[] } {
    const extra = layers ?? [];
    if (extra.length === 0) return { spec, layers: [] };
    try {
        // The stored document is the base; explicit layers win by org < project < repository.
        const merged = mergeHarnessLayers([{ layer: 'org', spec }, ...extra]);
        return { spec: merged.spec, layers: merged.layers.map((entry) => entry.layer) };
    } catch (error) {
        throw new BadRequestException(`Invalid harness layers: ${errorMessage(error)}`);
    }
}

/** Dependencies first; a cycle is reported once and left in a deterministic order. */
function orderPhases(phases: readonly HarnessPhase[], warnings: string[]): PhaseOrdering {
    const byId = new Map(phases.map((phase) => [phase.id, phase]));
    const state = new Map<string, 'visiting' | 'done'>();
    const order: string[] = [];
    const unknownRequires = new Map<string, string[]>();
    const warnedMissing = new Set<string>();
    const warnedCycle = new Set<string>();

    const visit = (id: string): void => {
        const status = state.get(id);
        if (status === 'done') return;
        if (status === 'visiting') {
            if (!warnedCycle.has(id)) {
                warnedCycle.add(id);
                warnings.push(`phase dependency cycle involves "${id}"`);
            }
            return;
        }
        const phase = byId.get(id);
        if (!phase) return;
        state.set(id, 'visiting');
        for (const required of phase.requires) {
            if (!byId.has(required)) {
                const list = unknownRequires.get(id) ?? [];
                if (!list.includes(required)) list.push(required);
                unknownRequires.set(id, list);
                if (!warnedMissing.has(`${id}:${required}`)) {
                    warnedMissing.add(`${id}:${required}`);
                    warnings.push(`phase "${id}" requires unknown phase "${required}"`);
                }
                continue;
            }
            visit(required);
        }
        state.set(id, 'done');
        order.push(id);
    };

    for (const phase of phases) visit(phase.id);

    const gates = new Map<string, { order: number; unknownRequires: string[] }>();
    for (const [index, id] of order.entries()) {
        gates.set(id, { order: index, unknownRequires: unknownRequires.get(id) ?? [] });
    }
    return { gates };
}

function splitCapability(capability: string, fallback: HarnessCapabilityKind): { kind: HarnessCapabilityKind; name: string } {
    const separator = capability.indexOf(':');
    if (separator === -1) return { kind: fallback, name: capability.trim() };
    const prefix = capability.slice(0, separator).trim();
    if (prefix === 'feature' || prefix === 'tool' || prefix === 'provider') {
        return { kind: prefix, name: capability.slice(separator + 1).trim() };
    }
    return { kind: fallback, name: capability.trim() };
}

function negotiateCapabilities(
    required: readonly string[],
    runtime: HarnessRuntimeCapabilityInput | undefined,
    extraSubstitutes: Record<string, readonly string[]> | undefined,
    warnings: string[],
): HarnessCapabilityGap[] {
    if (!runtime) {
        if (required.length > 0) {
            warnings.push(`no runtime capabilities supplied; ${required.length} requirement(s) were not negotiated`);
        }
        return [];
    }

    let check: ReturnType<typeof checkHarnessCapabilities>;
    try {
        check = checkHarnessCapabilities(required, runtime);
    } catch (error) {
        throw new BadRequestException(`Invalid runtime capabilities: ${errorMessage(error)}`);
    }

    const declared: Record<HarnessCapabilityKind, Set<string>> = {
        feature: new Set(check.runtime.features),
        tool: new Set(check.runtime.tools),
        provider: new Set(check.runtime.providers),
    };
    const table = { ...DEFAULT_CAPABILITY_SUBSTITUTES, ...(extraSubstitutes ?? {}) };

    return check.missing.map((gap) => {
        const alternatives = [...(table[gap.capability] ?? [])];
        return {
            ...gap,
            alternatives,
            substitutes: alternatives.filter((alternative) => {
                const parsed = splitCapability(alternative, gap.kind);
                return declared[parsed.kind].has(parsed.name);
            }),
        };
    });
}

function resolveModelRouting(
    metadata: Record<string, unknown>,
    override: HarnessPhaseModelRoutingInput | undefined,
    warnings: string[],
): HarnessModelRouting | null {
    const rawRouting = metadata.modelRouting ?? metadata.models;
    let metadataRouting: HarnessPhaseModelRoutingInput = {};
    if (rawRouting !== undefined && rawRouting !== null) {        const parsed = modelRoutingSchema.safeParse(rawRouting);
        if (parsed.success) metadataRouting = parsed.data;
        else warnings.push('metadata model routing was ignored: expected { default?, byPhase?, byRole? }');
    }

    const defaultModel = override?.default ?? metadataRouting.default ?? null;
    const byPhase = { ...(metadataRouting.byPhase ?? {}), ...(override?.byPhase ?? {}) };
    const byRole = { ...(metadataRouting.byRole ?? {}), ...(override?.byRole ?? {}) };
    if (!defaultModel && Object.keys(byPhase).length === 0 && Object.keys(byRole).length === 0) return null;
    return { default: defaultModel, byPhase, byRole };
}

function phaseModel(routing: HarnessModelRouting | null, phase: { id: string; role: HarnessExecutionPhase['role'] }): string | null {
    if (!routing) return null;
    return routing.byPhase[phase.id] ?? routing.byRole[phase.role] ?? routing.default;
}

/** Phase-level provider/model wins over the harness routing and the job default; unset fields stay unset. */
function phaseModelConfig(
    phase: HarnessPhase,
    routing: HarnessModelRouting | null,
    capabilities: HarnessExecutionProfile['capabilities'],
): HarnessModelCapability | null {
    const routed = phaseModel(routing, phase);
    const base = capabilities.model;
    const merged = {
        provider: phase.model?.provider ?? base?.provider ?? null,
        model: phase.model?.model ?? routed ?? base?.model ?? null,
        temperature: phase.model?.temperature ?? base?.temperature ?? null,
        reasoning: phase.model?.reasoning ?? base?.reasoning ?? null,
    };
    if (!merged.provider && !merged.model && merged.temperature === null && !merged.reasoning) return null;
    return merged;
}

function diagnosticReason(diagnostic: HarnessCompileDiagnostic): string {
    if (diagnostic.phaseId) {
        return `phase "${diagnostic.phaseId}": ${diagnostic.kind} "${diagnostic.name}": ${diagnostic.reason}`;
    }
    return `${diagnostic.kind} "${diagnostic.name}": ${diagnostic.reason}`;
}

function completionChanges(before: HarnessSpec, after: HarnessSpec): string[] {
    const labels = (spec: HarnessSpec): string[] => [
        ...spec.completion.requirePhases.map((value) => `phase "${value}"`),
        ...spec.completion.requireOutputs.map((value) => `output "${value}"`),
        ...spec.completion.criteria.map((value) => `criterion "${value}"`),
    ];
    const previous = new Set(labels(before));
    const next = new Set(labels(after));
    const lines: string[] = [];
    for (const label of next) if (!previous.has(label)) lines.push(`Completion check added: ${label}.`);
    for (const label of previous) if (!next.has(label)) lines.push(`Completion check removed: ${label}.`);
    if (before.completion.verifyCommand !== after.completion.verifyCommand) {
        lines.push(
            `Verify command changed from "${before.completion.verifyCommand || 'none'}" to "${after.completion.verifyCommand || 'none'}".`,
        );
    }
    return lines;
}

/** Plain-language lines over a structured spec diff, for the Studio's version comparison. */
export function summarizeHarnessDiff(diff: HarnessSpecDiff, completionLines: readonly string[] = []): string[] {
    if (diff.identical) return ['No changes between these versions.'];

    const lines: string[] = [];
    for (const field of diff.changedFields) {
        if (field === 'completion') {
            if (completionLines.length > 0) lines.push(...completionLines);
            else lines.push('Completion checks changed.');
        } else if (field === 'maxSteps') continue; // Already covered by the budget lines.
        else if (field === 'metadata') lines.push('Metadata changed.');
        else lines.push(`Harness ${field} changed.`);
    }
    for (const id of diff.addedPhases) lines.push(`Phase "${id}" was added.`);
    for (const id of diff.removedPhases) lines.push(`Phase "${id}" was removed.`);
    for (const change of diff.changedPhases) {
        const fields = change.changes.filter((field) => field !== 'prompt' && field !== 'budgets');
        if (fields.length > 0) lines.push(`Phase "${change.id}" changed: ${fields.join(', ')}.`);
    }
    if (diff.tools.added.length > 0) lines.push(`Tools newly allowed: ${diff.tools.added.join(', ')}.`);
    if (diff.tools.removed.length > 0) lines.push(`Tools no longer allowed: ${diff.tools.removed.join(', ')}.`);
    if (diff.tools.deniedAdded.length > 0) lines.push(`Tools newly denied: ${diff.tools.deniedAdded.join(', ')}.`);
    if (diff.tools.deniedRemoved.length > 0) lines.push(`Tools no longer denied: ${diff.tools.deniedRemoved.join(', ')}.`);
    for (const prompt of diff.prompts) {
        lines.push(`Phase "${prompt.phaseId}" prompt changed (${prompt.before.length} → ${prompt.after.length} characters).`);
    }
    for (const budget of diff.budgets) {
        const scope = budget.scope === 'harness' ? 'Harness' : `Phase "${budget.scope.replace(/^phase:/, '')}"`;
        lines.push(`${scope} ${budget.field} changed from ${budget.before} to ${budget.after}.`);
    }
    for (const name of diff.variables.added) lines.push(`Variable "${name}" was added.`);
    for (const name of diff.variables.removed) lines.push(`Variable "${name}" was removed.`);
    for (const name of diff.variables.changed) lines.push(`Variable "${name}" changed.`);

    return lines;
}

function buildRefusal(
    diagnostics: readonly HarnessCompileDiagnostic[],
    gaps: readonly HarnessCapabilityGap[],
    requireCapabilities: boolean,
): HarnessExecutionRefusal | null {
    const missingVariables = diagnostics.filter((entry) => entry.kind === 'missing').map((entry) => entry.name);
    const invalidVariables = diagnostics.filter((entry) => entry.kind === 'invalid').map((entry) => entry.name);
    const unresolvedPlaceholders = diagnostics
        .filter((entry) => entry.kind === 'unresolved_placeholder')
        .map((entry) => (entry.phaseId ? `${entry.phaseId}:${entry.name}` : entry.name));

    const reasons = diagnostics.map(diagnosticReason);
    const missingCapabilities = requireCapabilities ? gaps.map((gap) => gap.reason) : [];
    reasons.push(...missingCapabilities);

    if (reasons.length === 0) return null;
    return { reasons, missingVariables, invalidVariables, unresolvedPlaceholders, missingCapabilities };
}

/** Add reasons to a refusal, keeping the same shape whether or not one already existed. */
function appendRefusalReasons(refusal: HarnessExecutionRefusal | null, reasons: readonly string[]): HarnessExecutionRefusal | null {
    if (reasons.length === 0) return refusal;
    return {
        reasons: [...(refusal?.reasons ?? []), ...reasons],
        missingVariables: refusal?.missingVariables ?? [],
        invalidVariables: refusal?.invalidVariables ?? [],
        unresolvedPlaceholders: refusal?.unresolvedPlaceholders ?? [],
        missingCapabilities: refusal?.missingCapabilities ?? [],
    };
}

/**
 * Turns a stored harness document into the profile one job runs under: merged layers, rendered prompts,
 * capability negotiation, phase gates and per-phase models. No worker, no model, no database beyond DocumentsService.
 */
@Injectable()
export class HarnessExecutorService {
    constructor(private readonly documents: DocumentsService) {}

    async buildProfile(request: HarnessExecutorRequest): Promise<HarnessExecutionProfile> {
        // A stored rollout plan is enforced here: the job id picks the target version or the one before it.
        const routed = await this.rolloutRouting(request);
        const base = routed.document === request.document ? request : { ...request, document: routed.document };
        const control = this.applyRollout(await this.buildProfileInternal({ ...base, canary: undefined }), routed.rollout, routed.warning);
        if (!request.canary || !request.jobId) return control;

        const config = await this.canaryConfigFor(base);
        const assignment = assignHarnessCanary(request.jobId, config.percentage);
        if (assignment.lane === 'control' || !config.document) return { ...control, canary: assignment };

        try {
            const canary = await this.buildProfileInternal({ ...base, canary: undefined, document: config.document, ab: { percentage: 0 } });
            if (!canary.refusal) return { ...canary, canary: assignment, rollout: routed.rollout };
            const reason = canary.refusal.reasons.join('; ') || 'the canary harness cannot run here';
            return { ...control, canary: { ...assignment, fallbackReason: reason } };
        } catch (error) {
            return { ...control, canary: { ...assignment, fallbackReason: errorMessage(error) } };
        }
    }

    /**
     * Read the project's rollout plan and decide this job's version. A pinned document version wins: an explicit
     * pin is a deliberate override, not traffic. Absent a plan the request is untouched.
     */
    private async rolloutRouting(request: HarnessExecutorRequest): Promise<{ document: HarnessDocumentRef; rollout: HarnessRolloutAdmission | null; warning: string | null }> {
        if (!request.jobId || request.document.version) return { document: request.document, rollout: null, warning: null };
        const plan = await this.readRollout(request.document.scope, request.document.key);
        if (!plan) return { document: request.document, rollout: null, warning: null };
        let latestVersion: number | null = null;
        try {
            latestVersion = (await this.read({ ...request.document, version: undefined })).version;
        } catch {
            latestVersion = null;
        }
        const rollout = harnessRolloutAdmission(plan, request.jobId, latestVersion);
        return {
            document: rollout.version === null ? request.document : { ...request.document, version: rollout.version },
            rollout,
            warning: `rollout: ${rollout.reason}`,
        };
    }

    /** Attach the rollout decision and make an unrouteable job refuse instead of silently running the target. */
    private applyRollout(profile: HarnessExecutionProfile, rollout: HarnessRolloutAdmission | null, warning: string | null): HarnessExecutionProfile {
        if (!rollout) return profile;
        const warnings = warning ? [...profile.warnings, warning] : profile.warnings;
        if (rollout.version !== null) return { ...profile, warnings, rollout };
        return { ...profile, ok: false, warnings, rollout, refusal: appendRefusalReasons(profile.refusal, [rollout.reason]) };
    }

    private async buildProfileInternal(request: HarnessExecutorRequest): Promise<HarnessExecutionProfile> {
        const warnings: string[] = [];
        const variantA = await this.read(request.document);
        const abConfig = this.abConfigFor(request, variantA, warnings);

        let variant: HarnessExecutionProfile['variant'] = 'a';
        let ab: HarnessExecutionProfile['ab'] = null;
        if (abConfig.b) {
            if (request.jobId) {
                ab = assignHarnessAb(request.jobId, abConfig.percentage);
                variant = ab.variant;
            } else {
                warnings.push('A/B routing needs a job id; using variant a');
            }
        }

        const selected = variant === 'b' && abConfig.b ? await this.read(abConfig.b) : variantA;
        const composition = await this.resolveComposition(selected);
        for (const issue of composition.issues) warnings.push(issue.message);
        const merged = mergeSpec(composition.spec, request.layers);

        const phaseIds = new Set<string>();
        for (const phase of merged.spec.phases) {
            if (phaseIds.has(phase.id)) warnings.push(`duplicate phase id "${phase.id}"`);
            phaseIds.add(phase.id);
        }
        for (const id of merged.spec.completion.requirePhases) {
            if (!phaseIds.has(id)) warnings.push(`completion requires unknown phase "${id}"`);
        }
        const conflicts = (allow: readonly string[], deny: readonly string[]): string[] => allow.filter((tool) => deny.includes(tool));
        for (const tool of conflicts(merged.spec.tools.allow, merged.spec.tools.deny)) {
            warnings.push(`tool "${tool}" is both allowed and denied; deny wins`);
        }
        for (const phase of merged.spec.phases) {
            for (const tool of conflicts(phase.tools.allow, phase.tools.deny)) {
                warnings.push(`phase "${phase.id}" both allows and denies tool "${tool}"; deny wins`);
            }
        }

        const ordering = orderPhases(merged.spec.phases, warnings);
        const compiled = compileHarness(merged.spec, request.variables ?? {});
        for (const diagnostic of compiled.diagnostics) warnings.push(diagnosticReason(diagnostic));
        const capabilities = resolveHarnessCapabilities(merged.spec);
        if (capabilities.subagents && !capabilities.subagents.enabled && capabilities.subagents.max > 0) {
            warnings.push('sub-agents are disabled for this harness; no sub-agent will spawn');
        }

        const gaps = negotiateCapabilities(merged.spec.requiredCapabilities, request.runtime, request.substitutes, warnings);
        const environmentResolution =
            merged.spec.environments.length > 0
                ? request.environmentServices
                    ? resolveEnvironmentDependencies(merged.spec.environments, request.environmentServices)
                    : { attach: [], start: [], missing: [], skipped: merged.spec.environments, refused: false, reasons: [] }
                : null;
        if (environmentResolution && !request.environmentServices) {
            warnings.push('the harness requests environment services but none were supplied; they were not negotiated');
        }
        let refusal = buildRefusal(compiled.diagnostics, gaps, request.requireCapabilities !== false);
        if (environmentResolution?.refused) refusal = appendRefusalReasons(refusal, environmentResolution.reasons);
        const capabilityConflicts = phaseCapabilityConflicts(merged.spec);
        refusal = appendRefusalReasons(refusal, capabilityConflicts.map((conflict) => conflict.reason));
        const routing = resolveModelRouting(metadataOf(selected.data), request.models, warnings);
        if (routing) {
            for (const id of Object.keys(routing.byPhase)) {
                if (!compiled.phases.some((phase) => phase.id === id)) warnings.push(`model routing names unknown phase "${id}"`);
            }
        }
        const approvals = harnessApprovalMatrix(merged.spec);
        const phasePlans = planPhaseCapabilities(merged.spec);

        const phases: HarnessExecutionPhase[] = compiled.phases.map((phase) => {
            const gate = ordering.gates.get(phase.id) ?? { order: Number.MAX_SAFE_INTEGER, unknownRequires: [] };
            const source = merged.spec.phases.find((entry) => entry.id === phase.id);
            const modelConfig = source ? phaseModelConfig(source, routing, capabilities) : null;
            let skipped = false;
            let skipReason: string | null = null;
            if (source?.when.trim()) {
                const outcome = evaluateHarnessCondition(source.when, request.conditionContext ?? {});
                if (!outcome.ok) {
                    warnings.push(`phase "${phase.id}" condition is invalid: ${outcome.error}`);
                } else if (!outcome.value) {
                    skipped = true;
                    skipReason = `condition "${source.when}" is false`;
                    warnings.push(`phase "${phase.id}" will be skipped: ${source.when} is false`);
                }
            }
            return {
                id: phase.id,
                name: phase.name,
                role: phase.role,
                systemPrompt: phase.systemPrompt,
                prompt: phase.prompt,
                toolAllowlist: phase.toolAllowlist,
                toolDenylist: phase.toolDenylist,
                budgets: phase.budgets,
                outputContract: phase.outputContract,
                stopConditions: phase.stopConditions,
                approval: phase.approval,
                hooks: source?.hooks ?? [],
                model: modelConfig?.model ?? phaseModel(routing, phase),
                modelConfig,
                approvals,
                when: source?.when ?? '',
                skipped,
                skipReason,
                capabilities: phasePlans[phase.id] ?? { mcp: [], skills: [], knowledge: null },
                gate: {
                    phaseId: phase.id,
                    order: gate.order,
                    requires: [...phase.requires],
                    unknownRequires: gate.unknownRequires,
                    approval: phase.approval,
                },
            };
        });
        phases.sort((left, right) => left.gate.order - right.gate.order);

        return {
            ok: refusal === null,
            specId: compiled.specId,
            specVersion: compiled.version,
            document: { kind: selected.kind, scope: selected.scope, key: selected.key, version: selected.version },
            ab,
            variant,
            canary: null,
            rollout: null,
            hooks: merged.spec.hooks,
            environments: environmentResolution,
            approvals,
            layers: merged.layers,
            variables: compiled.variables,
            systemPrompt: compiled.systemPrompt,
            phases,
            toolAllowlist: compiled.toolAllowlist,
            budgets: compiled.budgets,
            completionChecks: compiled.completionChecks,
            gates: phases.map((phase) => phase.gate),
            capabilities,
            modelRouting: routing ?? undefined,
            warnings,
            missingCapabilities: gaps,
            refusal,
        };
    }

    /**
     * Just the routed provider/model of a stored harness. The worker needs it before it picks the provider plugin,
     * so it cannot wait for the full profile (which itself needs the resolved provider).
     */
    async readModel(ref: HarnessDocumentRef): Promise<HarnessModelCapability | null> {
        const document = await this.read(ref);
        return resolveHarnessCapabilities(parseSpec(document.data)).model;
    }

    /** The final prompt for one job: the harness prompt plus the job's task and repository context. */
    wrapJobPrompt(profile: HarnessExecutionProfile, job: HarnessJobContext = {}): string {
        const lines = [profile.systemPrompt, '', '## Job'];
        if (job.jobId?.trim()) lines.push(`- id: ${job.jobId.trim()}`);
        lines.push(`- task: ${job.task?.trim() || '(not provided)'}`);
        if (job.repositoryFullName?.trim()) lines.push(`- repository: ${job.repositoryFullName.trim()}`);
        if (job.eventKind?.trim()) lines.push(`- event: ${job.eventKind.trim()}`);
        if (job.projectInstructions?.trim()) lines.push('', '## Project instructions', job.projectInstructions.trim());
        return lines.join('\n');
    }

    /** The checks a job must satisfy before it counts as done, grouped for the caller. */
    buildCompletionContract(profile: HarnessExecutionProfile): HarnessJobCompletionContract {
        const checks = profile.completionChecks;
        return {
            checks,
            requiredPhases: checks.filter((check) => check.kind === 'phase').map((check) => check.value),
            requiredOutputs: checks.filter((check) => check.kind === 'output').map((check) => check.value),
            criteria: checks.filter((check) => check.kind === 'criterion').map((check) => check.value),
            verifyCommand: checks.find((check) => check.kind === 'command')?.value ?? '',
        };
    }

    /** Static validation of a stored harness, including the runtime features it would need. No job is created. */
    async lint(request: HarnessLintRequest): Promise<HarnessLintReport> {
        const document = await this.read(request.document);
        const composition = await this.resolveComposition(document);
        return this.lintSpec(document, composition.spec, request, composition.issues);
    }

    /** Lint any spec against a document address; used for the stored version and for lint-fix previews alike. */
    private lintSpec(
        document: { kind: string; scope: string; key: string; version: number },
        spec: HarnessSpec,
        request: HarnessLintRequest,
        compositionIssues: readonly HarnessCompositionIssue[] = [],
    ): HarnessLintReport {
        const options = this.lintOptions(request);
        const result = lintHarness(spec, compositionIssues.length > 0 ? { ...options, compositionIssues } : options);
        const capabilities = {
            required: [...spec.requiredCapabilities],
            checked: request.runtime !== undefined,
            satisfied: [] as string[],
            missing: [] as HarnessLintReport['capabilities']['missing'],
        };
        if (request.runtime) {
            const check = checkHarnessCapabilities(spec.requiredCapabilities, request.runtime);
            capabilities.satisfied = check.satisfied;
            capabilities.missing = check.missing;
        }
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            ok: result.ok && capabilities.missing.length === 0,
            issues: result.issues,
            errors: result.errors,
            warnings: result.warnings,
            resolvedCapabilities: result.capabilities,
            capabilities,
        };
    }

    /** The lint options a request implies: explicit lists win, otherwise the declared runtime fills them. */
    private lintOptions(request: HarnessLintRequest): HarnessLintOptions {
        const knownTools = request.knownTools ?? (request.runtime?.tools?.length ? request.runtime.tools : undefined);
        const knownProviders = request.knownProviders ?? (request.runtime?.providers?.length ? request.runtime.providers : undefined);
        return {
            readOnlyRoles: request.readOnlyRoles,
            writeTools: request.writeTools,
            ...(knownTools ? { knownTools } : {}),
            ...(knownProviders ? { knownProviders } : {}),
            ...(request.knownMcpServers ? { knownMcpServers: request.knownMcpServers } : {}),
            ...(request.knownSkills ? { knownSkills: request.knownSkills } : {}),
            ...(request.knownKnowledgeSources ? { knownKnowledgeSources: request.knownKnowledgeSources } : {}),
            ...(request.knownSubagentRoles ? { knownSubagentRoles: request.knownSubagentRoles } : {}),
        };
    }

    /**
     * Walk the `extends` chain from this document up to its oldest base. The document's own explicit fields are the
     * last patch; nothing a base never declared resets a value below it. Cycles and missing bases become issues, and
     * the local document is still returned so the Studio can show what it wrote.
     */
    async resolveComposition(document: DocumentView): Promise<HarnessResolvedComposition & { base: HarnessCompositionRef | null }> {
        const collected: Array<{ ref: HarnessCompositionRef; patch: HarnessSpecPatch }> = [];
        const issues: HarnessCompositionIssue[] = [];
        const walk: string[] = [];
        const seen = new Set<string>();
        let current: DocumentView | null = document;

        while (current) {
            const ref: HarnessCompositionRef = { kind: current.kind, scope: current.scope, key: current.key, version: current.version };
            const id = compositionKey(ref);
            if (seen.has(id)) {
                issues.push({ code: 'composition_cycle', message: `extends cycle: ${[...walk, id].join(' → ')}`, key: current.key });
                break;
            }
            seen.add(id);
            walk.push(id);
            try {
                collected.push({ ref, patch: explicitHarnessPatch(current.data) });
            } catch (error) {
                issues.push({ code: 'composition_invalid_base', message: `harness “${current.key}” is not a valid base: ${errorMessage(error)}`, key: current.key });
                break;
            }
            const parent = extendsOf(current.data);
            if (!parent) break;
            try {
                current = await this.documents.get(parent.kind, parent.scope, parent.key, parent.version);
            } catch (error) {
                if (!(error instanceof NotFoundException)) throw error;
                issues.push({ code: 'composition_missing_base', message: `base harness “${parent.key}” was not found in ${parent.scope}`, key: parent.key });
                current = null;
            }
        }

        const chain = collected.map((entry) => entry.ref).reverse();
        let spec: HarnessSpec;
        let overriddenFields: string[] = [];
        let inheritedFields: string[] = [];
        try {
            if (!extendsOf(document.data)) {
                // A standalone document must be a complete harness; only `extends` chains may be partial overrides.
                spec = parseSpec(document.data);
                overriddenFields = Object.keys(explicitHarnessPatch(document.data)).sort();
            } else {
                if (chain.length === 0) throw new Error('no readable harness document in the chain');
                const composed = composeHarnessPatches(collected.map((entry) => entry.patch).reverse());
                spec = composed.spec;
                overriddenFields = composed.overriddenFields;
                inheritedFields = composed.inheritedFields;
            }
        } catch (error) {
            issues.push({ code: 'composition_invalid_base', message: `the composition could not be merged: ${errorMessage(error)}`, key: document.key });
            spec = parseSpec(document.data);
        }
        return {
            base: chain.length > 1 ? chain[chain.length - 2]! : null,
            chain,
            spec,
            overriddenFields,
            inheritedFields,
            issues,
            ok: issues.length === 0,
        };
    }

    /** The composition report the Studio shows: base chain, overridden fields, merged spec and lint. */
    async composition(ref: HarnessDocumentRef): Promise<HarnessCompositionReport> {
        const document = await this.read(ref);
        const composed = await this.resolveComposition(document);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            base: composed.base,
            chain: composed.chain,
            spec: composed.spec,
            overriddenFields: composed.overriddenFields,
            inheritedFields: composed.inheritedFields,
            issues: composed.issues,
            ok: composed.ok,
            lint: this.lintSpec(document, composed.spec, { document: ref }, composed.issues),
        };
    }

    /** The policy bundle library, in a stable order. */
    presets(): HarnessPolicyPreset[] {
        return [...HARNESS_POLICY_PRESETS];
    }

    /** Apply a policy preset to a stored harness. Without `save` this only previews the spec, diff and lint. */
    async applyPreset(request: HarnessPresetApplyRequest): Promise<HarnessPresetApplyResult> {
        const document = await this.read(request.document);
        const before = parseSpec(document.data);
        const result = applyHarnessPolicyPreset(before, request.preset);
        const written = request.save ? await this.documents.put(document.kind, document.scope, document.key, { ...result.spec }) : document;
        const address = { kind: written.kind, scope: written.scope, key: written.key, version: written.version };
        return {
            document: address,
            spec: result.spec,
            preset: result.preset,
            changes: result.changes,
            diff: diffHarnessSpecs(before, result.spec),
            lint: this.lintSpec(address, result.spec, {
                document: { ...request.document, version: written.version },
                ...(request.knownTools ? { knownTools: request.knownTools } : {}),
            }),
            saved: Boolean(request.save),
        };
    }

    /** Detect legacy or missing fields and propose the deterministic migration. Nothing is written. */
    async migrationPlan(ref: HarnessDocumentRef): Promise<HarnessMigrationPlanReport> {
        const document = await this.read(ref);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            migration: planHarnessMigration(document.data, { key: document.key }),
        };
    }

    /** Preview or save the migrated harness as a new version, with the diff against the stored document and lint. */
    async migrationApply(request: HarnessMigrationApplyRequest): Promise<HarnessMigrationApplyResult> {
        const document = await this.read(request.document);
        const plan = planHarnessMigration(document.data, { key: document.key });
        if (!plan.spec) {
            throw new BadRequestException(`The harness cannot be migrated: ${plan.issues.join('; ') || 'the document is not an object'}`);
        }
        let before: HarnessSpec | null = null;
        try {
            before = parseSpec(document.data);
        } catch {
            before = null;
        }
        const written = request.save ? await this.documents.put(document.kind, document.scope, document.key, { ...plan.spec }) : document;
        const address = { kind: written.kind, scope: written.scope, key: written.key, version: written.version };
        return {
            document: address,
            spec: plan.spec,
            diff: before ? diffHarnessSpecs(before, plan.spec) : null,
            lint: this.lintSpec(address, plan.spec, {
                document: { ...request.document, version: written.version },
                ...(request.knownTools ? { knownTools: request.knownTools } : {}),
            }),
            applied: plan.steps.map((step) => step.path),
            saved: Boolean(request.save),
        };
    }

    /** Weighted harness health for every harness in a scope: lint, eval/conformance, usage, canary and coverage. */
    async health(request: HarnessHealthRequest): Promise<HarnessHealthResponse> {
        const documents = await this.documents.list('harness', request.scope);
        const wanted = request.keys ? new Set(request.keys) : null;
        const usage = await this.usage(request.scope);
        const harnesses: HarnessHealthEntry[] = [];

        for (const document of documents) {
            if (wanted && !wanted.has(document.key)) continue;
            let composed: Awaited<ReturnType<HarnessExecutorService['resolveComposition']>>;
            try {
                composed = await this.resolveComposition(document);
            } catch {
                continue;
            }
            const spec = composed.spec;
            const lintRequest: HarnessLintRequest = {
                document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
                ...(request.knownTools ? { knownTools: request.knownTools } : {}),
                ...(request.runtime ? { runtime: request.runtime } : {}),
            };
            const lint = lintHarness(spec, { ...this.lintOptions(lintRequest), ...(composed.issues.length > 0 ? { compositionIssues: composed.issues } : {}) });
            const points = await this.storedConformancePoints(document.scope, document.key);
            const trend = buildHarnessConformanceTrend(document.key, points);
            const row = usage.rows.find((entry) => entry.project === document.scope && entry.harnessKey === document.key) ?? null;
            const metadata = abMetadataSchema.safeParse(metadataOf(document.data));
            const canary = metadata.success ? metadata.data : {};
            const health = scoreHarnessHealth({
                spec,
                lint: { ok: lint.ok, errors: lint.errors.length, warnings: lint.warnings.length },
                conformance:
                    trend.runs > 0
                        ? {
                              latestScore: trend.latest?.score ?? null,
                              regressions: trend.latest?.regressions ?? 0,
                              runs: trend.runs,
                              delta: trend.delta,
                              points: points.map((point) => point.score),
                          }
                        : null,
                usage: row ? { jobs: row.jobs, successRate: row.successRate, meanEvalScore: row.meanEvalScore } : null,
                canary: { configured: Boolean(canary.canaryKey), percentage: canary.canaryPercentage ?? 0 },
            });
            harnesses.push({
                document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
                health,
                lint: { ok: lint.ok, errors: lint.errors.length, warnings: lint.warnings.length },
                usage: { jobs: row?.jobs ?? 0, lastUsedAt: row?.lastUsedAt ?? null },
            });
        }

        harnesses.sort((left, right) => left.health.score - right.health.score || left.document.key.localeCompare(right.document.key));
        const average = harnesses.length === 0 ? 0 : Math.round(harnesses.reduce((sum, entry) => sum + entry.health.score, 0) / harnesses.length);
        return { scope: request.scope, harnesses, average };
    }

    /** Lint a stored harness and return one concrete patch per fixable issue, plus the issues that need a person. */
    async lintFixes(request: HarnessLintRequest): Promise<HarnessLintFixReport> {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        const report = await this.lint(request);
        const fixes = suggestHarnessLintFixes(spec, this.lintOptions(request));
        return { document: report.document, report, fixes, manual: unfixableHarnessLintIssues(fixes, report.issues) };
    }

    /** Apply suggested fixes. With `save` the patched spec becomes a new version; otherwise it is only returned. */
    async applyLintFixes(request: HarnessLintFixApplyRequest): Promise<HarnessLintFixApplyResult> {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        const suggestions = suggestHarnessLintFixes(spec, request.knownTools ? { knownTools: request.knownTools } : {});
        const chosen = request.fixIds ? suggestions.filter((fix) => request.fixIds!.includes(fix.id)) : suggestions;
        const unknown = (request.fixIds ?? []).filter((id) => !suggestions.some((fix) => fix.id === id));
        const result = applyHarnessLintFixes(spec, chosen);

        let savedDocument = document;
        if (request.save) {
            savedDocument = await this.documents.put(document.kind, document.scope, document.key, { ...result.spec });
        }
        const remaining = this.lintSpec(
            { kind: savedDocument.kind, scope: savedDocument.scope, key: savedDocument.key, version: savedDocument.version },
            result.spec,
            {
                document: { ...request.document, version: savedDocument.version },
                ...(request.knownTools ? { knownTools: request.knownTools } : {}),
            },
        );
        return {
            document: { kind: savedDocument.kind, scope: savedDocument.scope, key: savedDocument.key, version: savedDocument.version },
            spec: result.spec,
            applied: result.applied,
            skipped: [...result.skipped, ...unknown],
            saved: Boolean(request.save),
            remaining,
        };
    }

    /** The phase graph: layers, edges, cycles and unreachable phases, for the Studio's DAG view. */
    async dag(ref: HarnessDocumentRef): Promise<HarnessDagReport> {
        const document = await this.read(ref);
        const spec = parseSpec(document.data);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            dag: buildHarnessDag(spec),
        };
    }

    /** The template library, with every spec parsed so the Studio can create it without re-validating. */
    templates(): HarnessTemplateEntry[] {
        return harnessTemplateList().map((entry) => ({ ...entry, spec: harnessSpecSchema.parse(entry.spec) }));
    }

    /** Infer variables from a JSON sample and/or prompt placeholders. Nothing is stored. */
    inferVariables(request: HarnessVariableInferenceRequest): HarnessVariableInferenceResult {
        let sample: unknown;
        if (request.sample && request.sample.trim() !== '') {
            try {
                sample = JSON.parse(request.sample);
            } catch (error) {
                throw new BadRequestException(`The sample is not valid JSON: ${errorMessage(error)}`);
            }
        }
        return inferHarnessVariables({
            ...(sample !== undefined ? { sample } : {}),
            ...(request.prompt ? { prompt: request.prompt } : {}),
        });
    }

    /** Tokens and cost per phase before a run starts; deterministic and assumption-driven. */
    async estimate(request: HarnessEstimateRequest): Promise<HarnessEstimateReport> {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            estimate: estimateHarnessCost(spec, {
                ...(request.variables ? { variables: request.variables } : {}),
                ...(request.assumptions ? { assumptions: request.assumptions } : {}),
            }),
        };
    }

    /** Conformance score history for a harness key, with the newest point and the regression flag. */
    async conformanceTrend(ref: HarnessDocumentRef): Promise<HarnessConformanceTrendReport> {
        const document = await this.read(ref);
        const points = await this.storedConformancePoints(document.scope, document.key);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            trend: buildHarnessConformanceTrend(document.key, points),
        };
    }

    /** Copy a stored harness to another key or scope. Refuses to overwrite the destination. */
    async clone(request: HarnessCloneRequest): Promise<DocumentView> {
        const source = await this.read(request.from);
        const spec = parseSpec(source.data);
        const kind = request.to.kind ?? source.kind;
        const existing = (await this.documents.list(kind, request.to.scope)).some((document) => document.key === request.to.key);
        if (existing) {
            throw new ConflictException(`A ${kind} document named “${request.to.key}” already exists in ${request.to.scope}`);
        }
        const data: Record<string, unknown> = {
            ...spec,
            id: request.to.key,
            ...(request.name ? { name: request.name } : {}),
        };
        return this.documents.put(kind, request.to.scope, request.to.key, data);
    }

    /** The stored harness document as-is, for a JSON download. */
    async exportDocument(ref: HarnessDocumentRef): Promise<DocumentView> {
        return this.read(ref);
    }

    /** Validate a pasted or uploaded harness and store it; a collision is refused unless `overwrite` is set. */
    async importDocument(request: HarnessImportRequest): Promise<{ document: DocumentView; created: boolean }> {
        const spec = parseSpec(request.data);
        const existing = (await this.documents.list('harness', request.scope)).some((document) => document.key === request.key);
        if (existing && !request.overwrite) {
            throw new ConflictException(`A harness named “${request.key}” already exists in ${request.scope}`);
        }
        const document = await this.documents.put('harness', request.scope, request.key, { ...spec, id: request.key });
        return { document, created: !existing };
    }

    /** Compile a stored harness with sample inputs without creating a job; also lints it. */
    async simulateCompile(request: Omit<HarnessExecutorRequest, 'jobId' | 'ab' | 'substitutes'>): Promise<{ profile: HarnessExecutionProfile; lint: HarnessLintReport }> {
        const profile = await this.buildProfile(request);
        const lint = await this.lint({ document: request.document, runtime: request.runtime });
        return { profile, lint };
    }

    /** Compare two stored versions and describe the prompt, tool, budget and completion changes. */
    async diff(from: HarnessDocumentRef, to: HarnessDocumentRef): Promise<HarnessDiffReport> {
        const before = await this.read(from);
        const after = await this.read(to);
        const beforeSpec = parseSpec(before.data);
        const afterSpec = parseSpec(after.data);
        const diff = diffHarnessSpecs(beforeSpec, afterSpec);
        return {
            from: { kind: before.kind, scope: before.scope, key: before.key, version: before.version },
            to: { kind: after.kind, scope: after.scope, key: after.key, version: after.version },
            diff,
            summary: summarizeHarnessDiff(diff, completionChanges(beforeSpec, afterSpec)),
        };
    }

    /** Replay recorded task samples against a stored harness, offline. No job, model or worker is touched. */
    async runConformance(request: HarnessConformanceRequest): Promise<HarnessConformanceReport> {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        const samples: HarnessRecordedSample[] = [...(request.samples ?? [])];
        for (const ref of request.sampleDocuments ?? []) {
            const sampleDocument = await this.documents.get('harness-sample', ref.scope, ref.key, ref.version);
            const raw = sampleDocument.data.samples;
            if (!Array.isArray(raw)) {
                throw new BadRequestException(`Sample document “${ref.key}” has no samples array`);
            }
            samples.push(...(raw as HarnessRecordedSample[]));
        }
        if (samples.length === 0) throw new BadRequestException('No recorded samples were supplied or stored');
        const results = runHarnessSampleSuite(spec, samples);
        const passed = results.filter((result) => result.passed).length;
        const report: Omit<HarnessConformanceReport, 'recorded'> = {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            total: results.length,
            passed,
            failed: results.length - passed,
            score: results.length === 0 ? 0 : Math.round((passed / results.length) * 100),
            regressions: results.filter((result) => result.regression).map((result) => result.name),
            results,
        };
        const recorded = await this.recordConformance(document, report);
        return { ...report, recorded };
    }

    /** Appends a run to the harness's trend document. A storage failure returns null rather than failing the run. */
    private async recordConformance(
        document: DocumentView,
        report: Omit<HarnessConformanceReport, 'recorded'>,
    ): Promise<HarnessConformanceRunPoint | null> {
        const point: HarnessConformanceRunPoint = {
            at: new Date().toISOString(),
            documentVersion: document.version,
            score: report.score,
            total: report.total,
            passed: report.passed,
            failed: report.failed,
            regressions: report.regressions.length,
        };
        try {
            const existing = await this.storedConformancePoints(document.scope, document.key);
            await this.documents.put(HARNESS_CONFORMANCE_KIND, document.scope, document.key, {
                harnessKey: document.key,
                runs: appendConformancePoint(existing, point),
            });
            return point;
        } catch {
            return null;
        }
    }

    private async storedConformancePoints(scope: string, key: string): Promise<HarnessConformanceRunPoint[]> {
        try {
            const document = await this.documents.get(HARNESS_CONFORMANCE_KIND, scope, key);
            return parseConformancePoints(document.data.runs);
        } catch (error) {
            if (error instanceof NotFoundException) return [];
            throw error;
        }
    }

    /** Parse agent config files into a draft harness and its compiled preview. Nothing is saved. */
    async importConfig(request: HarnessConfigImportRequest): Promise<{
        draft: HarnessSpec;
        preview: string;
        sources: Array<{ path: string; kind: 'agents' | 'claude' | 'cursor' }>;
        warnings: string[];
    }> {
        let imported: ReturnType<typeof importHarnessConfig>;
        try {
            imported = importHarnessConfig(request.files, { ...(request.id ? { id: request.id } : {}), ...(request.name ? { name: request.name } : {}) });
        } catch (error) {
            throw new BadRequestException(errorMessage(error));
        }
        return { ...imported, preview: compileHarness(imported.draft).preview };
    }

    private async read(ref: HarnessDocumentRef): Promise<DocumentView> {
        return this.documents.get(kindOf(ref), ref.scope, ref.key, ref.version);
    }

    // ------------------------------------------------------------------ A/B experiments

    /** Store an experiment config. Recorded outcomes are kept when the same experiment is edited. */
    async saveExperiment(request: HarnessExperimentSaveRequest): Promise<DocumentView> {
        const config = parseHarnessExperimentConfig(request.config);
        let outcomes: unknown[] = [];
        try {
            const existing = await this.documents.get(HARNESS_EXPERIMENT_KIND, request.scope, request.key);
            if (Array.isArray(existing.data.outcomes)) outcomes = existing.data.outcomes;
        } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
        }
        return this.documents.put(HARNESS_EXPERIMENT_KIND, request.scope, request.key, { config, outcomes });
    }

    private async readExperiment(ref: HarnessExperimentRef): Promise<{
        document: DocumentView;
        config: HarnessExperimentConfig;
        outcomes: HarnessExperimentStoredOutcome[];
    }> {
        const document = await this.documents.get(HARNESS_EXPERIMENT_KIND, ref.scope, ref.key);
        let config: HarnessExperimentConfig;
        try {
            config = parseHarnessExperimentConfig(document.data.config);
        } catch {
            throw new BadRequestException(`Experiment “${ref.key}” has no valid control/candidate configuration`);
        }
        const stored = z
            .array(harnessExperimentOutcomeSchema.extend({ variantForAssignment: z.enum(['a', 'b']) }))
            .safeParse(document.data.outcomes);
        return { document, config, outcomes: stored.success ? stored.data : [] };
    }

    async assignExperiment(request: HarnessExperimentAssignRequest): Promise<{
        experiment: HarnessExperimentRef;
        percentage: number;
        assignments: Array<{
            jobId: string;
            percentage: number;
            bucket: number;
            variant: 'a' | 'b';
            document: { kind: string; scope: string; key: string; version: number | null };
        }>;
    }> {
        const { config } = await this.readExperiment(request.experiment);
        const seen = new Set<string>();
        const assignments = request.jobIds
            .filter((jobId) => {
                if (seen.has(jobId)) return false;
                seen.add(jobId);
                return true;
            })
            .map((jobId) => {
                const assignment = assignHarnessExperiment(config, jobId);
                return {
                    jobId,
                    percentage: assignment.percentage,
                    bucket: assignment.bucket,
                    variant: assignment.variant,
                    document: {
                        kind: assignment.document.kind ?? 'harness',
                        scope: assignment.document.scope,
                        key: assignment.document.key,
                        version: assignment.document.version ?? null,
                    },
                };
            });
        return { experiment: request.experiment, percentage: config.percentage, assignments };
    }

    async recordExperimentOutcome(request: HarnessExperimentRecordRequest): Promise<{
        experiment: HarnessExperimentRef;
        assignment: {
            jobId: string;
            percentage: number;
            bucket: number;
            variant: 'a' | 'b';
            document: { kind: string; scope: string; key: string; version: number | null };
        };
        outcome: HarnessExperimentOutcome & { variant: 'a' | 'b' };
        recorded: number;
    }> {
        const existing = await this.readExperiment(request.experiment);
        const parsed = harnessExperimentOutcomeInputSchema.parse(request.outcome);
        const outcome: HarnessExperimentOutcome = {
            jobId: parsed.jobId,
            success: parsed.success,
            durationMs: parsed.durationMs,
            costUsd: parsed.costUsd ?? 0,
            evalScore: parsed.evalScore ?? null,
            at: parsed.at?.trim() || new Date().toISOString(),
        };
        const assignment = assignHarnessExperiment(existing.config, outcome.jobId);
        const stored = assignStoredOutcome(existing.config, outcome);
        const outcomes = [...existing.outcomes.filter((entry) => entry.jobId !== stored.jobId), stored];
        await this.documents.put(HARNESS_EXPERIMENT_KIND, request.experiment.scope, request.experiment.key, {
            config: existing.config,
            outcomes,
        });
        await this.recordUsage({
            project: request.experiment.scope,
            harnessKey: assignment.document.key,
            harnessVersion: assignment.document.version ?? null,
            jobId: outcome.jobId,
            status: outcome.success ? 'succeeded' : 'failed',
            durationMs: outcome.durationMs,
            costUsd: outcome.costUsd,
            evalScore: outcome.evalScore,
            variant: assignment.variant,
            experiment: request.experiment.key,
            at: outcome.at,
        });
        return {
            experiment: request.experiment,
            assignment: {
                jobId: assignment.jobId,
                percentage: assignment.percentage,
                bucket: assignment.bucket,
                variant: assignment.variant,
                document: {
                    kind: assignment.document.kind ?? 'harness',
                    scope: assignment.document.scope,
                    key: assignment.document.key,
                    version: assignment.document.version ?? null,
                },
            },
            outcome: { ...outcome, variant: stored.variantForAssignment },
            recorded: outcomes.length,
        };
    }

    async experimentReport(ref: HarnessExperimentRef): Promise<HarnessExperimentReport> {
        const { config, outcomes } = await this.readExperiment(ref);
        const report = summarizeHarnessExperiment(config, outcomes);
        return { ...report, experiment: { ...report.experiment, scope: ref.scope, key: ref.key } };
    }

    // ------------------------------------------------------------------ output contract and prompt diff

    /** Turn the visual field list into a contract plus JSON Schema and a sample payload. */
    buildOutputContract(request: HarnessOutputContractRequest): HarnessOutputContractBuild {
        const fields = request.fields.map((field) => harnessContractFieldSchema.parse(field));
        return buildHarnessOutputContract(fields, request.format ?? 'json', request.sample);
    }

    /** Render both prompt sources with the same variable values, then diff them. */
    async promptDiff(request: HarnessPromptDiffRequest): Promise<HarnessPromptDiff> {
        const variables = request.variables ?? {};
        const before = await this.renderPromptSource(request.from, variables);
        const after = await this.renderPromptSource(request.to, variables);
        return diffHarnessPrompts(before, after);
    }

    private async renderPromptSource(
        source: HarnessPromptSourceRequest,
        variables: Record<string, unknown>,
    ): Promise<HarnessPromptSide> {
        if (source.text !== undefined) {
            const literal = Object.fromEntries(
                Object.entries(variables).filter(
                    (entry): entry is [string, string | number | boolean] =>
                        typeof entry[1] === 'string' || typeof entry[1] === 'number' || typeof entry[1] === 'boolean',
                ),
            );
            const rendered = renderHarnessPrompt(source.text, literal);
            return promptSide(rendered.text, rendered.missing);
        }
        if (!source.document) throw new BadRequestException('A prompt source needs either text or a document');
        const document = await this.read(source.document);
        const spec = parseSpec(document.data);
        const phase = source.phaseId ? spec.phases.find((entry) => entry.id === source.phaseId) : spec.phases[0];
        if (!phase) {
            throw new BadRequestException(
                source.phaseId
                    ? `Harness “${document.key}” has no phase “${source.phaseId}”`
                    : `Harness “${document.key}” declares no phase`,
            );
        }
        const resolved = resolveHarnessVariables(spec.variables, variables);
        const rendered = renderHarnessPrompt(phase.prompt, resolved.values);
        return promptSide(rendered.text, rendered.missing, {
            document: { scope: document.scope, key: document.key, version: document.version },
            phaseId: phase.id,
        });
    }

    // ------------------------------------------------------------------ hook library

    /** Reusable named hook commands stored as documents, each with its safety review. */
    async hookLibrary(scope: string): Promise<{ hooks: HarnessHookLibraryItem[] }> {
        const documents = await this.documents.list(HARNESS_HOOK_LIBRARY_KIND, scope);
        const hooks = documents.flatMap((document): HarnessHookLibraryItem[] => {
            const entry = harnessHookLibraryEntrySchema.safeParse(document.data);
            if (!entry.success) return [];
            return [
                {
                    key: document.key,
                    scope: document.scope,
                    version: document.version,
                    entry: entry.data,
                    safety: lintHarnessHookCommand(entry.data.command),
                },
            ];
        });
        return { hooks };
    }

    async saveHook(request: HarnessHookSaveRequest): Promise<{ document: DocumentView; item: HarnessHookLibraryItem }> {
        const entry = harnessHookLibraryEntrySchema.parse({ ...request.entry, name: request.entry.name || request.key });
        const document = await this.documents.put(HARNESS_HOOK_LIBRARY_KIND, request.scope, request.key, entry);
        return {
            document,
            item: { key: request.key, scope: request.scope, version: document.version, entry, safety: lintHarnessHookCommand(entry.command) },
        };
    }

    /** Attach library hooks to one phase. An unsafe command stops the attach and names the issue. */
    async attachHooks(request: HarnessHookAttachRequest): Promise<{
        document: { kind: string; scope: string; key: string; version: number };
        spec: HarnessSpec;
        attached: string[];
        safety: Array<{ key: string; safe: boolean; issues: HarnessHookLibraryItem['safety']['issues'] }>;
        saved: boolean;
        warnings: string[];
    }> {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        const phase = spec.phases.find((entry) => entry.id === request.phaseId);
        if (!phase) throw new BadRequestException(`Harness “${document.key}” has no phase “${request.phaseId}”`);

        const library = await this.documentLibrary(document.scope);
        const safety: Array<{ key: string; safe: boolean; issues: HarnessHookLibraryItem['safety']['issues'] }> = [];
        const warnings: string[] = [];
        const hooks: HarnessHook[] = [];
        for (const key of request.hooks) {
            const entry = library.get(key);
            if (!entry) throw new BadRequestException(`No hook library entry named “${key}” in ${document.scope}`);
            const review = lintHarnessHookCommand(entry.command);
            safety.push({ key, ...review });
            if (!review.safe) {
                throw new BadRequestException(
                    `Hook “${key}” is unsafe: ${review.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message).join('; ')}`,
                );
            }
            for (const issue of review.issues) warnings.push(`Hook “${key}”: ${issue.message}`);
            hooks.push(
                harnessHookSchema.parse({
                    id: key,
                    event: entry.event,
                    tools: entry.tools,
                    command: entry.command,
                    timeoutMs: entry.timeoutMs,
                    enabled: true,
                }),
            );
        }

        for (const hook of hooks) {
            const index = phase.hooks.findIndex((entry) => entry.id === hook.id);
            if (index === -1) phase.hooks.push(hook);
            else phase.hooks[index] = hook;
        }
        const next = harnessSpecSchema.parse(spec);
        let saved = false;
        let address = { kind: document.kind, scope: document.scope, key: document.key, version: document.version };
        if (request.save) {
            const written = await this.documents.put(document.kind, document.scope, document.key, { ...next });
            address = { kind: written.kind, scope: written.scope, key: written.key, version: written.version };
            saved = true;
        }
        return { document: address, spec: next, attached: hooks.map((hook) => hook.id), safety, saved, warnings };
    }

    private async documentLibrary(scope: string): Promise<Map<string, HarnessHookLibraryItem['entry']>> {
        const documents = await this.documents.list(HARNESS_HOOK_LIBRARY_KIND, scope);
        const library = new Map<string, HarnessHookLibraryItem['entry']>();
        for (const document of documents) {
            const entry = harnessHookLibraryEntrySchema.safeParse(document.data);
            if (entry.success) library.set(document.key, entry.data);
        }
        return library;
    }

    // ------------------------------------------------------------------ capability requirements

    /** Aggregate what every harness in a scope needs and whether the supplied inventory covers it. */
    async capabilityRequirements(request: HarnessCapabilityReportRequest) {
        const documents = await this.documents.list('harness', request.scope);
        const wanted = request.keys ? new Set(request.keys) : null;
        const specs = documents.flatMap((document) => {
            if (wanted && !wanted.has(document.key)) return [];
            const parsed = harnessSpecSchema.safeParse(document.data);
            return parsed.success ? [{ scope: document.scope, key: document.key, spec: parsed.data }] : [];
        });
        return buildHarnessCapabilityReport(specs, request.inventory ?? {});
    }

    // ------------------------------------------------------------------ usage audit

    /** Append one run to the project + harness usage document. */
    async recordUsage(request: HarnessUsageRecordRequest): Promise<{ document: DocumentView; record: HarnessRunRecord }> {
        const record = harnessRunRecordSchema.parse({ ...request, at: (request.at ?? '').trim() || new Date().toISOString() });
        let existing: HarnessRunRecord[] = [];
        try {
            const document = await this.documents.get(HARNESS_USAGE_KIND, record.project, record.harnessKey);
            const parsed = z.array(harnessRunRecordSchema).safeParse(document.data.records);
            if (parsed.success) existing = parsed.data;
        } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
        }
        const document = await this.documents.put(HARNESS_USAGE_KIND, record.project, record.harnessKey, {
            records: appendHarnessRunRecord(existing, record),
        });
        return { document, record };
    }

    /** Per project and harness: jobs, success, medians and the last run. */
    async usage(scope?: string): Promise<HarnessUsageReport> {
        const documents = await this.documents.list(HARNESS_USAGE_KIND, scope);
        const records = documents.flatMap((document) => {
            const parsed = z.array(harnessRunRecordSchema).safeParse(document.data.records);
            return parsed.success ? parsed.data : [];
        });
        return summarizeHarnessUsage(records);
    }

    async usageCsv(scope?: string): Promise<{ csv: string }> {
        const report = await this.usage(scope);
        return { csv: harnessUsageCsv(report.rows) };
    }

    private async canaryConfigFor(request: HarnessExecutorRequest): Promise<{ percentage: number; document: HarnessDocumentRef | null }> {
        const control = await this.read(request.document);
        const parsed = abMetadataSchema.safeParse(metadataOf(control.data));
        const metadata = parsed.success ? parsed.data : {};
        const document =
            request.canary?.document ??
            (metadata.canaryKey
                ? { kind: control.kind, scope: control.scope, key: metadata.canaryKey, version: metadata.canaryVersion }
                : null);
        const raw = request.canary?.percentage ?? metadata.canaryPercentage ?? 0;
        const percentage = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
        return { percentage, document };
    }

    private abConfigFor(request: HarnessExecutorRequest, document: DocumentView, warnings: string[]): ResolvedAbConfig {
        const parsed = abMetadataSchema.safeParse(metadataOf(document.data));
        let metadata: z.infer<typeof abMetadataSchema> = {};
        if (parsed.success) metadata = parsed.data;
        else warnings.push('metadata A/B settings were ignored: expected abPercentage, abKey and abVersion');

        const metadataB =
            !request.ab?.b && metadata.abKey
                ? {
                      kind: document.kind,
                      scope: document.scope,
                      key: metadata.abKey,
                      version: metadata.abVersion,
                  }
                : null;
        const b: HarnessDocumentRef | null = request.ab?.b ?? metadataB;
        const raw = request.ab?.percentage ?? metadata.abPercentage ?? (b ? 50 : 0);
        const percentage = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
        if (raw !== percentage) warnings.push(`A/B percentage ${raw} was clamped to ${percentage}`);
        if (!b && percentage > 0) warnings.push('A/B routing is configured but no variant b document is set; using variant a');

        return { percentage, b };
    }

    // ------------------------------------------------------------------ inline prompt editor

    /** Edit one phase prompt: lint the draft against declared variables, suggest names, preview the render and optionally save. */
    async editPrompt(request: {
        document: HarnessDocumentRef;
        phaseId: string;
        prompt: string;
        variables?: Record<string, unknown>;
        save?: boolean;
    }) {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        if (!spec.phases.some((phase) => phase.id === request.phaseId)) {
            throw new BadRequestException(`Phase "${request.phaseId}" does not exist in this harness`);
        }
        const draft = applyHarnessPromptDraft(spec, request.phaseId, request.prompt);
        const written = request.save ? await this.documents.put(document.kind, document.scope, document.key, { ...draft }) : document;
        const address = { kind: written.kind, scope: written.scope, key: written.key, version: written.version };
        return {
            document: address,
            phaseId: request.phaseId,
            spec: draft,
            issues: lintHarnessPrompt(spec, request.prompt),
            suggestions: harnessPromptSuggestions(spec, request.prompt),
            preview: previewHarnessPromptDraft(request.prompt, request.variables ?? {}),
            diff: diffHarnessSpecs(spec, draft),
            lint: this.lintSpec(address, draft, { document: { ...request.document, version: written.version } }),
            saved: Boolean(request.save),
        };
    }

    // ------------------------------------------------------------------ cost and latency simulator

    /** Price every configured model over the same spec; the stored run history anchors the time estimate. */
    async simulateCosts(request: {
        document: HarnessDocumentRef;
        models: Array<{ model: string; provider?: string; inputUsdPerMillion?: number; outputUsdPerMillion?: number; tokensPerSecond?: number }>;
        variables?: Record<string, unknown>;
        history?: { jobs?: number; medianDurationMs?: number | null; medianCostUsd?: number | null };
        assumptions?: Record<string, number>;
    }) {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        const row = (await this.usage(document.scope)).rows.find(
            (entry) => entry.project === document.scope && entry.harnessKey === document.key,
        );
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            simulation: simulateHarnessCosts({
                spec,
                models: request.models,
                ...(request.variables ? { variables: request.variables } : {}),
                history: request.history ?? {
                    jobs: row?.jobs ?? 0,
                    medianDurationMs: row?.medianDurationMs ?? null,
                    medianCostUsd: row?.medianCostUsd ?? null,
                    phases: row?.phaseMedians ?? [],
                },
                ...(request.assumptions ? { assumptions: request.assumptions } : {}),
            }),
        };
    }

    // ------------------------------------------------------------------ staged rollout

    /** The stored rollout plan for one project harness, or null, plus the executor's honest enforcement label. */
    async rollout(request: { scope: string; key: string }): Promise<{ plan: HarnessRolloutPlan | null; enforcement: HarnessRolloutEnforcement }> {
        const plan = await this.readRollout(request.scope, request.key);
        let latestVersion: number | null = null;
        try {
            latestVersion = (await this.read({ scope: request.scope, key: request.key })).version;
        } catch {
            latestVersion = null;
        }
        return { plan, enforcement: harnessRolloutEnforcement(plan, latestVersion) };
    }

    /** Create or replace the rollout plan; stages are normalized and history starts at the first stage. */
    async saveRollout(request: {
        scope: string;
        key: string;
        targetVersion?: number | null;
        stages?: number[];
        policy?: { minSamples?: number; maxFailureRate?: number; fallbackOnRefusal?: boolean };
    }): Promise<{ plan: HarnessRolloutPlan }> {
        await this.read({ scope: request.scope, key: request.key });
        const existing = await this.readRollout(request.scope, request.key);
        const plan = defaultHarnessRolloutPlan({
            project: request.scope,
            harnessKey: request.key,
            targetVersion: request.targetVersion ?? null,
            stages: request.stages ?? existing?.stages ?? [...HARNESS_ROLLOUT_STAGES],
            policy: {
                minSamples: request.policy?.minSamples ?? existing?.policy.minSamples ?? 3,
                maxFailureRate: request.policy?.maxFailureRate ?? existing?.policy.maxFailureRate ?? 0.25,
                fallbackOnRefusal: request.policy?.fallbackOnRefusal ?? existing?.policy.fallbackOnRefusal ?? true,
            },
        });
        await this.documents.put(HARNESS_ROLLOUT_KIND, request.scope, request.key, { ...plan });
        return { plan };
    }

    /** Evaluate a rollout from supplied outcomes or the stored usage, and optionally persist the decision. */
    async evaluateRolloutPlan(request: {
        scope: string;
        key: string;
        outcomes?: Array<{ status: 'succeeded' | 'failed' | 'cancelled'; refused?: boolean }>;
        apply?: boolean;
    }) {
        const plan = await this.readRollout(request.scope, request.key);
        if (!plan) throw new NotFoundException(`No rollout plan for harness “${request.key}” in ${request.scope}`);
        const outcomes = (request.outcomes ?? (await this.rolloutOutcomes(request.scope, request.key))).map((outcome) => ({
            status: outcome.status,
            refused: outcome.refused ?? false,
        }));
        const decision = evaluateHarnessRollout(plan, outcomes);
        const next = request.apply === false ? plan : applyHarnessRolloutDecision(plan, decision, new Date().toISOString());
        if (request.apply !== false) await this.documents.put(HARNESS_ROLLOUT_KIND, request.scope, request.key, { ...next });
        return { plan: next, decision };
    }

    private async readRollout(scope: string, key: string): Promise<HarnessRolloutPlan | null> {
        try {
            const document = await this.documents.get(HARNESS_ROLLOUT_KIND, scope, key);
            const parsed = harnessRolloutPlanSchema.safeParse(document.data);
            return parsed.success ? parsed.data : null;
        } catch (error) {
            if (error instanceof NotFoundException || (error instanceof Error && /missing document|not found/i.test(error.message))) return null;
            throw error;
        }
    }

    private async rolloutOutcomes(scope: string, key: string): Promise<Array<{ status: 'succeeded' | 'failed' | 'cancelled'; refused: boolean }>> {
        try {
            const document = await this.documents.get(HARNESS_USAGE_KIND, scope, key);
            const parsed = z.array(harnessRunRecordSchema).safeParse(document.data.records);
            return parsed.success ? parsed.data.map((record) => ({ status: record.status, refused: false })) : [];
        } catch (error) {
            if (error instanceof NotFoundException) return [];
            throw error;
        }
    }

    // ------------------------------------------------------------------ explain this spec

    /** Deterministic natural-language summary of a stored harness. No model is called. */
    async explain(request: { document: HarnessDocumentRef }) {
        const document = await this.read(request.document);
        const spec = parseSpec(document.data);
        return {
            document: { kind: document.kind, scope: document.scope, key: document.key, version: document.version },
            explanation: explainHarnessSpec(spec),
        };
    }

    // ------------------------------------------------------------------ reusable phase snippets

    /** Every stored snippet in a scope, newest version of each key. */
    async snippets(scope: string): Promise<{ snippets: Array<{ key: string; version: number; snippet: HarnessPhaseSnippet }> }> {
        const documents = await this.documents.list(HARNESS_SNIPPET_KIND, scope);
        const snippets = documents.flatMap((document) => {
            const parsed = harnessPhaseSnippetSchema.safeParse(document.data);
            return parsed.success ? [{ key: document.key, version: document.version, snippet: parsed.data }] : [];
        });
        return { snippets: snippets.sort((left, right) => left.key.localeCompare(right.key)) };
    }

    /** Save a phase as a snippet, either copied from a stored harness or supplied inline. Versions are documents. */
    async saveSnippet(request: {
        scope: string;
        key: string;
        name?: string;
        description?: string;
        document?: HarnessDocumentRef;
        phaseId?: string;
        phase?: HarnessPhase;
    }): Promise<{ document: DocumentView; entry: { key: string; version: number; snippet: HarnessPhaseSnippet } }> {
        let spec: HarnessSpec | null = null;
        let phase = request.phase ?? null;
        let source: HarnessPhaseSnippet['source'] = null;
        if (request.document) {
            if (!request.phaseId) throw new BadRequestException('phaseId is required when saving a snippet from a stored harness');
            const document = await this.read(request.document);
            spec = parseSpec(document.data);
            phase = spec.phases.find((candidate) => candidate.id === request.phaseId) ?? null;
            if (!phase) throw new BadRequestException(`Phase "${request.phaseId}" does not exist in this harness`);
            source = { scope: document.scope, key: document.key, phaseId: phase.id, version: document.version };
        }
        if (!phase) throw new BadRequestException('Supply a document and phaseId, or an inline phase');
        const context = spec ?? harnessSpecSchema.parse({ id: 'snippet', name: 'Snippet', version: '1.0.0' });
        const snippet = phaseToSnippet(phase, context, source, request.name ?? phase.name);
        const stored = harnessPhaseSnippetSchema.parse({
            ...snippet,
            ...(request.description ? { description: request.description } : {}),
        });
        const document = await this.documents.put(HARNESS_SNIPPET_KIND, request.scope, request.key, { ...stored });
        return { document, entry: { key: request.key, version: document.version, snippet: stored } };
    }

    /** Insert a stored snippet into a harness, merge its variables and optionally save a new version. */
    async insertSnippet(request: {
        document: HarnessDocumentRef;
        snippet: { scope: string; key: string; version?: number };
        phaseId?: string;
        name?: string;
        before?: string;
        save?: boolean;
    }) {
        const target = await this.read(request.document);
        const spec = parseSpec(target.data);
        const stored = await this.documents.get(HARNESS_SNIPPET_KIND, request.snippet.scope, request.snippet.key, request.snippet.version);
        const parsed = harnessPhaseSnippetSchema.safeParse(stored.data);
        if (!parsed.success) throw new BadRequestException(`Snippet “${request.snippet.key}” is not a phase snippet`);
        const result = insertHarnessSnippet(spec, parsed.data, {
            ...(request.phaseId ? { phaseId: request.phaseId } : {}),
            ...(request.name ? { name: request.name } : {}),
            ...(request.before ? { before: request.before } : {}),
        });
        const written = request.save ? await this.documents.put(target.kind, target.scope, target.key, { ...result.spec }) : target;
        const address = { kind: written.kind, scope: written.scope, key: written.key, version: written.version };
        return {
            document: address,
            spec: result.spec,
            phaseId: result.phaseId,
            addedVariables: result.addedVariables,
            warnings: result.warnings,
            diff: diffHarnessSpecs(spec, result.spec),
            lint: this.lintSpec(address, result.spec, { document: { ...request.document, version: written.version } }),
            saved: Boolean(request.save),
        };
    }

    // ------------------------------------------------------------------ cross-project scorecards

    /** Rank harnesses across projects on success, cost, latency and health. */
    async scorecards(scope?: string) {
        const usage = await this.usage(scope);
        const scopes = scope ? [scope] : [...new Set((await this.documents.list('harness')).map((document) => document.scope))];
        const health = [];
        for (const current of scopes) {
            try {
                const report = await this.health({ scope: current });
                health.push(
                    ...report.harnesses.map((entry) => ({
                        project: current,
                        harnessKey: entry.document.key,
                        score: entry.health.score,
                        grade: entry.health.grade,
                        errors: entry.lint.errors,
                        warnings: entry.lint.warnings,
                    })),
                );
            } catch {
                // A scope that cannot be read is left out; the scorecard still ranks what it has.
            }
        }
        return buildHarnessScorecards(usage, health);
    }

    async scorecardsCsv(scope?: string): Promise<{ csv: string }> {
        return { csv: harnessScorecardsCsv(await this.scorecards(scope)) };
    }
}
