/**
 * Runtime adapter contract.
 *
 * One interface for local command workers, Docker wrappers, Kubernetes and SSH. Every operation returns a typed result;
 * probes and health checks never throw, so a dashboard can render an unavailable runtime instead of crashing.
 */

import type { RotationRequest, RotationResult } from './secrets';
import type { Snapshot, SnapshotInput } from './snapshot';

export const RUNTIME_CAPABILITIES = ['git', 'shell', 'browser', 'mcp', 'docker'] as const;
export type RuntimeCapability = (typeof RUNTIME_CAPABILITIES)[number];

/** Capabilities a job can require; `docker` describes the runtime itself, not the worker. */
export const WORKER_REQUIREMENTS = ['git', 'shell', 'browser', 'mcp'] as const;
export type WorkerRequirement = (typeof WORKER_REQUIREMENTS)[number];

export type RuntimeKind = 'local' | 'docker' | 'kubernetes' | 'ssh';

export type AdapterErrorCode =
    | 'unsupported'
    | 'unavailable'
    | 'invalid'
    | 'not-found'
    | 'failed'
    | 'timeout'
    | 'output-limit';

export interface AdapterError {
    code: AdapterErrorCode;
    message: string;
    detail?: string;
}

export type AdapterResult<T> = { ok: true; value: T } | { ok: false; error: AdapterError };

export interface CapabilityState {
    supported: boolean;
    /** Present when the capability is unavailable, or when a supported capability has a caveat. */
    reason?: string;
}

export type CapabilityMap = Record<RuntimeCapability, CapabilityState>;

export interface CapabilityReport {
    adapterId: string;
    kind: RuntimeKind;
    /** The runtime itself can be reached; individual capabilities may still be unavailable. */
    available: boolean;
    detail: string;
    capabilities: CapabilityMap;
}

export interface WorkerCreateSpec {
    jobId: string;
    /** Container image for Docker/Kubernetes; ignored by the local adapter. */
    image?: string;
    /** Command for the local adapter; ignored by container adapters. */
    command?: readonly string[];
    env?: Readonly<Record<string, string>>;
    cwd?: string;
    labels?: Readonly<Record<string, string>>;
}

export interface WorkerHandle {
    workerId: string;
    adapterId: string;
    jobId: string;
    image?: string;
    createdAt: number;
}

export interface StopOptions {
    /** Seconds to wait after SIGTERM before SIGKILL. Defaults to 5. */
    timeoutSeconds?: number;
}

export interface ExecOptions {
    timeoutMs?: number;
    /** Hard cap per stream; exceeding it kills the command and returns `output-limit`. */
    maxOutputBytes?: number;
    cwd?: string;
    env?: Readonly<Record<string, string>>;
}

export interface ExecResult {
    exitCode: number;
    stdout: string;
    stderr: string;
    durationMs: number;
}

export interface HealthReport {
    adapterId: string;
    ok: boolean;
    detail: string;
    checkedAt: number;
}

export interface RuntimeAdapter {
    readonly id: string;
    readonly kind: RuntimeKind;
    readonly aliases: readonly string[];

    /** Never throws: failures become `available: false` with a reason. */
    probeCapabilities(): Promise<CapabilityReport>;
    createWorker(spec: WorkerCreateSpec): Promise<AdapterResult<WorkerHandle>>;
    startWorker(handle: WorkerHandle): Promise<AdapterResult<void>>;
    stopWorker(handle: WorkerHandle, options?: StopOptions): Promise<AdapterResult<void>>;
    exec(handle: WorkerHandle, command: readonly string[], options?: ExecOptions): Promise<AdapterResult<ExecResult>>;
    snapshot(handle: WorkerHandle, input?: SnapshotInput): Promise<AdapterResult<Snapshot>>;
    restore(snapshot: Snapshot): Promise<AdapterResult<void>>;
    /** Rotate credentials in place. Adapters that need a restart return `unsupported` instead of pretending. */
    rotate(request: RotationRequest): Promise<AdapterResult<RotationResult>>;
    health(): Promise<HealthReport>;
}

export const ok = <T>(value: T): AdapterResult<T> => ({ ok: true, value });

export const fail = <T = never>(code: AdapterErrorCode, message: string, detail?: string): AdapterResult<T> => ({
    ok: false,
    error: detail === undefined ? { code, message } : { code, message, detail },
});

export const unsupported = <T = never>(message: string, detail?: string): AdapterResult<T> =>
    fail('unsupported', message, detail);

export const errorMessage = (error: unknown): string => {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    return 'unknown error';
};

/** All capabilities off with the same reason, used when a runtime is absent. */
export function unavailableCapabilities(reason: string): CapabilityMap {
    return Object.fromEntries(
        RUNTIME_CAPABILITIES.map((capability) => [capability, { supported: false, reason }]),
    ) as CapabilityMap;
}

/** Start from "not declared" and overlay what a connector really reported. No capability is inferred. */
export function declaredCapabilities(
    reason: string,
    declared?: Partial<Record<RuntimeCapability, CapabilityState>>,
): CapabilityMap {
    const map = unavailableCapabilities(reason);
    for (const capability of RUNTIME_CAPABILITIES) {
        const state = declared?.[capability];
        if (!state) continue;
        map[capability] = state.supported
            ? state.reason === undefined
                ? { supported: true }
                : { supported: true, reason: state.reason }
            : { supported: false, reason: state.reason ?? reason };
    }
    return map;
}

export function capabilitySummary(report: CapabilityReport, requirement: WorkerRequirement): CapabilityState {
    return report.capabilities[requirement];
}
