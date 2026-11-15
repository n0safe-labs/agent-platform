/**
 * The one place the studio touches the harness and workflow libraries. Documents are free-form JSON; this boundary
 * parses them with the libraries' own schemas first, so the UI never hands an unparsed object to a compiler or linter.
 */
import {
    harnessSpecSchema,
    workflowSpecSchema,
    compileHarness,
    lintHarness,
    simulateHarness,
    harnessAbBucket,
    routeHarnessAb,
    diffHarnessSpecs,
    checkHarnessCapabilities,
    validateWorkflow,
    estimateWorkflow,
    simulateWorkflow,
    compareWorkflowVersions,
    topologicalLevels as workflowLevels,
    parallelBatches,
    WORKFLOW_TEMPLATES,
    WORKFLOW_TEMPLATE_IDS,
} from '@agent-platform/api-contracts';
import type {
    HarnessSpec,
    HarnessSimulationOptions,
    HarnessRuntimeCapabilityInput,
    HarnessSimulationEventInput,
    WorkflowSpec,
    WorkflowTemplateId,
    SimulationOptions,
} from '@agent-platform/api-contracts';

export interface ParseFailure {
    ok: false;
    issues: unknown;
}
export type Parsed<T> = { ok: true; value: T } | ParseFailure;

export function parseHarness(value: unknown): Parsed<HarnessSpec> {
    const result = harnessSpecSchema.safeParse(value);
    return result.success ? { ok: true, value: result.data } : { ok: false, issues: result.error.issues };
}

export function parseWorkflow(value: unknown): Parsed<WorkflowSpec> {
    const result = workflowSpecSchema.safeParse(value);
    return result.success ? { ok: true, value: result.data } : { ok: false, issues: result.error.issues };
}

export const compile = (spec: HarnessSpec, provided: Record<string, unknown> = {}) => compileHarness(spec, provided);
export const lint = (spec: HarnessSpec) => lintHarness(spec);
export const simulate = (spec: HarnessSpec, event: HarnessSimulationEventInput, options?: HarnessSimulationOptions) => simulateHarness(spec, event, options);
export const diffHarness = (from: HarnessSpec, to: HarnessSpec) => diffHarnessSpecs(from, to);
export const harnessBucket = (jobId: string) => harnessAbBucket(jobId);
/** The percentage is the share routed to variant `b`; the router is binary by design. */
export const route = (jobId: string, percentage: number) => routeHarnessAb(jobId, percentage);
export const capabilities = (required: readonly string[], runtime: HarnessRuntimeCapabilityInput) => checkHarnessCapabilities(required, runtime);

export const validateWf = (spec: WorkflowSpec) => validateWorkflow(spec);
export const planWf = (spec: WorkflowSpec) => estimateWorkflow(spec);
export const simulateWf = (spec: WorkflowSpec, inputs: Record<string, unknown>, options?: SimulationOptions) => simulateWorkflow(spec, inputs, options);
export const diffWf = (from: WorkflowSpec, to: WorkflowSpec) => compareWorkflowVersions(from, to);
export const levelsWf = (spec: WorkflowSpec) => workflowLevels(spec);
export const batchesWf = (spec: WorkflowSpec) => parallelBatches(spec);

/** A `schedule` trigger's detail is a cron when it has five fields; anything else falls back to Monday morning. */
export function cronFromTrigger(detail: string): string {
    const cron = detail.trim();
    return cron.split(/\s+/).length === 5 ? cron : '0 9 * * 1';
}

export interface WorkflowTemplateEntry {
    id: WorkflowTemplateId;
    name: string;
    description: string;
    spec: WorkflowSpec;
}

/** `WORKFLOW_TEMPLATES` is keyed by id; the gallery wants a stable ordered list. */
export function workflowTemplates(): WorkflowTemplateEntry[] {
    return WORKFLOW_TEMPLATE_IDS.map((id) => {
        const spec = WORKFLOW_TEMPLATES[id];
        return { id, name: spec.name, description: spec.description, spec };
    });
}
