import { BadRequestException, Injectable } from '@nestjs/common';
import {
    assignHarnessAb,
    checkHarnessCapabilities,
    compileHarness,
    harnessSpecSchema,
    mergeHarnessLayers,
    type HarnessCompileDiagnostic,
    type HarnessLayer,
    type HarnessLayerSpec,
    type HarnessPhase,
    type HarnessRuntimeCapabilityInput,
    type HarnessSpec,
} from '@agent-platform/api-contracts';
import { z } from 'zod';
import { DocumentsService, type DocumentView } from '@/modules/documents/documents.service';
import type {
    HarnessCapabilityGap,
    HarnessCapabilityKind,
    HarnessDocumentRef,
    HarnessExecutionPhase,
    HarnessExecutionProfile,
    HarnessExecutionRefusal,
    HarnessExecutorRequest,
    HarnessJobCompletionContract,
    HarnessJobContext,
    HarnessModelRouting,
    HarnessPhaseModelRoutingInput,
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

function diagnosticReason(diagnostic: HarnessCompileDiagnostic): string {
    if (diagnostic.phaseId) {
        return `phase "${diagnostic.phaseId}": ${diagnostic.kind} "${diagnostic.name}": ${diagnostic.reason}`;
    }
    return `${diagnostic.kind} "${diagnostic.name}": ${diagnostic.reason}`;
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

/**
 * Turns a stored harness document into the profile one job runs under: merged layers, rendered prompts,
 * capability negotiation, phase gates and per-phase models. No worker, no model, no database beyond DocumentsService.
 */
@Injectable()
export class HarnessExecutorService {
    constructor(private readonly documents: DocumentsService) {}

    async buildProfile(request: HarnessExecutorRequest): Promise<HarnessExecutionProfile> {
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
        const spec = parseSpec(selected.data);
        const merged = mergeSpec(spec, request.layers);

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

        const gaps = negotiateCapabilities(merged.spec.requiredCapabilities, request.runtime, request.substitutes, warnings);
        const refusal = buildRefusal(compiled.diagnostics, gaps, request.requireCapabilities !== false);
        const routing = resolveModelRouting(metadataOf(selected.data), request.models, warnings);
        if (routing) {
            for (const id of Object.keys(routing.byPhase)) {
                if (!compiled.phases.some((phase) => phase.id === id)) warnings.push(`model routing names unknown phase "${id}"`);
            }
        }

        const phases: HarnessExecutionPhase[] = compiled.phases.map((phase) => {
            const gate = ordering.gates.get(phase.id) ?? { order: Number.MAX_SAFE_INTEGER, unknownRequires: [] };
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
                model: phaseModel(routing, phase),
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
            layers: merged.layers,
            variables: compiled.variables,
            systemPrompt: compiled.systemPrompt,
            phases,
            toolAllowlist: compiled.toolAllowlist,
            budgets: compiled.budgets,
            completionChecks: compiled.completionChecks,
            gates: phases.map((phase) => phase.gate),
            modelRouting: routing ?? undefined,
            warnings,
            missingCapabilities: gaps,
            refusal,
        };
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

    private async read(ref: HarnessDocumentRef): Promise<DocumentView> {
        return this.documents.get(kindOf(ref), ref.scope, ref.key, ref.version);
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
}
