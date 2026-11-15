/**
 * Kubernetes and SSH share one shape: inject a connector and delegate, or report unavailable with a clear reason.
 * Nothing is inferred from a connector's name; capabilities are only what the connector declares.
 */

import {
    declaredCapabilities,
    errorMessage,
    fail,
    ok,
    unavailableCapabilities,
    unsupported,
    type AdapterResult,
    type CapabilityReport,
    type ExecOptions,
    type ExecResult,
    type HealthReport,
    type RuntimeAdapter,
    type RuntimeKind,
    type StopOptions,
    type WorkerCreateSpec,
    type WorkerHandle,
} from './runtime-adapter';
import { assertRotationRequest, type RotationRequest, type RotationResult } from './secrets';
import type { Snapshot, SnapshotInput } from './snapshot';

export interface RemoteProbe {
    available: boolean;
    detail?: string;
    /** Only declared capabilities are reported; anything omitted stays unsupported. */
    capabilities?: Partial<CapabilityReport['capabilities']>;
}

/** Optional operations. Missing methods are reported as unsupported, never as success. */
export interface RemoteConnector {
    probe(): Promise<RemoteProbe>;
    createWorker?(spec: WorkerCreateSpec): Promise<WorkerHandle>;
    startWorker?(handle: WorkerHandle): Promise<void>;
    stopWorker?(handle: WorkerHandle, options?: StopOptions): Promise<void>;
    exec?(handle: WorkerHandle, command: readonly string[], options?: ExecOptions): Promise<ExecResult>;
    snapshot?(handle: WorkerHandle, input?: SnapshotInput): Promise<Snapshot>;
    restore?(snapshot: Snapshot): Promise<void>;
    rotate?(request: RotationRequest): Promise<RotationResult>;
    health?(): Promise<{ ok: boolean; detail?: string }>;
}

export interface RemoteAdapterOptions {
    id?: string;
    aliases?: readonly string[];
    connector?: RemoteConnector;
    now?: () => number;
}

export class RemoteRuntimeAdapter implements RuntimeAdapter {
    readonly id: string;
    readonly kind: RuntimeKind;
    readonly aliases: readonly string[];

    private readonly label: string;
    private readonly connector: RemoteConnector | undefined;
    private readonly now: () => number;

    constructor(kind: 'kubernetes' | 'ssh', label: string, options: RemoteAdapterOptions = {}) {
        this.kind = kind;
        this.label = label;
        this.id = options.id ?? kind;
        this.aliases = options.aliases ?? [];
        this.connector = options.connector;
        this.now = options.now ?? Date.now;
    }

    private missing(): string {
        return `No ${this.label} connector is configured`;
    }

    async probeCapabilities(): Promise<CapabilityReport> {
        if (!this.connector) {
            return {
                adapterId: this.id,
                kind: this.kind,
                available: false,
                detail: this.missing(),
                capabilities: unavailableCapabilities(this.missing()),
            };
        }

        let probe: RemoteProbe;
        try {
            probe = await this.connector.probe();
        } catch (error) {
            const detail = `${this.label} connector probe failed: ${errorMessage(error)}`;
            return {
                adapterId: this.id,
                kind: this.kind,
                available: false,
                detail,
                capabilities: unavailableCapabilities(detail),
            };
        }

        const undeclared = `${this.label} connector did not declare this capability`;
        return {
            adapterId: this.id,
            kind: this.kind,
            available: probe.available === true,
            detail: probe.detail ?? (probe.available ? `${this.label} connector is reachable` : `${this.label} runtime is unavailable`),
            capabilities: probe.available
                ? declaredCapabilities(undeclared, probe.capabilities)
                : unavailableCapabilities(probe.detail ?? `${this.label} runtime is unavailable`),
        };
    }

    async createWorker(spec: WorkerCreateSpec): Promise<AdapterResult<WorkerHandle>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.createWorker) return unsupported(`${this.label} connector does not implement worker creation`);
        try {
            return ok(await this.connector.createWorker(spec));
        } catch (error) {
            return fail('failed', `${this.label} worker creation failed: ${errorMessage(error)}`);
        }
    }

    async startWorker(handle: WorkerHandle): Promise<AdapterResult<void>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.startWorker) return unsupported(`${this.label} connector does not implement worker start`);
        try {
            await this.connector.startWorker(handle);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `${this.label} worker start failed: ${errorMessage(error)}`);
        }
    }

    async stopWorker(handle: WorkerHandle, options?: StopOptions): Promise<AdapterResult<void>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.stopWorker) return unsupported(`${this.label} connector does not implement worker stop`);
        try {
            await this.connector.stopWorker(handle, options);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `${this.label} worker stop failed: ${errorMessage(error)}`);
        }
    }

    async exec(
        handle: WorkerHandle,
        command: readonly string[],
        options?: ExecOptions,
    ): Promise<AdapterResult<ExecResult>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.exec) return unsupported(`${this.label} connector does not implement exec`);
        try {
            return ok(await this.connector.exec(handle, command, options));
        } catch (error) {
            return fail('failed', `${this.label} exec failed: ${errorMessage(error)}`);
        }
    }

    async snapshot(handle: WorkerHandle, input?: SnapshotInput): Promise<AdapterResult<Snapshot>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.snapshot) return unsupported(`${this.label} connector does not implement snapshots`);
        try {
            return ok(await this.connector.snapshot(handle, input));
        } catch (error) {
            return fail('failed', `${this.label} snapshot failed: ${errorMessage(error)}`);
        }
    }

    async restore(snapshot: Snapshot): Promise<AdapterResult<void>> {
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.restore) return unsupported(`${this.label} connector does not implement restore`);
        try {
            await this.connector.restore(snapshot);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `${this.label} restore failed: ${errorMessage(error)}`);
        }
    }

    async rotate(request: RotationRequest): Promise<AdapterResult<RotationResult>> {
        try {
            assertRotationRequest(request);
        } catch (error) {
            return fail('invalid', errorMessage(error));
        }
        if (!this.connector) return unsupported(this.missing());
        if (!this.connector.rotate) return unsupported(`${this.label} connector does not implement credential rotation`);
        try {
            return ok(await this.connector.rotate(request));
        } catch (error) {
            return fail('failed', `${this.label} credential rotation failed: ${errorMessage(error)}`);
        }
    }

    async health(): Promise<HealthReport> {
        if (!this.connector) {
            return { adapterId: this.id, ok: false, detail: this.missing(), checkedAt: this.now() };
        }
        if (this.connector.health) {
            try {
                const health = await this.connector.health();
                return {
                    adapterId: this.id,
                    ok: health.ok,
                    detail: health.detail ?? (health.ok ? `${this.label} connector is healthy` : `${this.label} connector is unhealthy`),
                    checkedAt: this.now(),
                };
            } catch (error) {
                return {
                    adapterId: this.id,
                    ok: false,
                    detail: `${this.label} health check failed: ${errorMessage(error)}`,
                    checkedAt: this.now(),
                };
            }
        }
        const probe = await this.probeCapabilities();
        return { adapterId: this.id, ok: probe.available, detail: probe.detail, checkedAt: this.now() };
    }
}
