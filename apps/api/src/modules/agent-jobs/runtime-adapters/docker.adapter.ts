/**
 * Docker adapter wrapper.
 *
 * The wrapper knows nothing about the Docker socket, host names or a cluster: it asks an injected driver whether Docker
 * is reachable, delegates worker operations, and reports a missing driver as unavailable. A driver that does not declare
 * image capabilities gets no invented git/shell support.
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
    type StopOptions,
    type WorkerCreateSpec,
    type WorkerHandle,
} from './runtime-adapter';
import { assertRotationRequest, type RotationRequest, type RotationResult } from './secrets';
import type { Snapshot, SnapshotInput } from './snapshot';

export interface DockerProbe {
    available: boolean;
    detail?: string;
    /** Only declared capabilities are reported; anything omitted stays unsupported. */
    capabilities?: Partial<CapabilityReport['capabilities']>;
}

export interface DockerDriver {
    probe(): Promise<DockerProbe>;
    createWorker(spec: WorkerCreateSpec): Promise<WorkerHandle>;
    startWorker(handle: WorkerHandle): Promise<void>;
    stopWorker(handle: WorkerHandle, options?: StopOptions): Promise<void>;
    exec(handle: WorkerHandle, command: readonly string[], options?: ExecOptions): Promise<ExecResult>;
    snapshot?(handle: WorkerHandle, input?: SnapshotInput): Promise<Snapshot>;
    restore?(snapshot: Snapshot): Promise<void>;
    rotate?(request: RotationRequest): Promise<RotationResult>;
    health?(): Promise<{ ok: boolean; detail?: string }>;
}

export interface DockerAdapterOptions {
    id?: string;
    aliases?: readonly string[];
    driver?: DockerDriver;
    now?: () => number;
}

export class DockerRuntimeAdapter implements RuntimeAdapter {
    readonly id: string;
    readonly kind = 'docker' as const;
    readonly aliases: readonly string[];

    private readonly driver: DockerDriver | undefined;
    private readonly now: () => number;

    constructor(options: DockerAdapterOptions = {}) {
        this.id = options.id ?? 'docker';
        this.aliases = options.aliases ?? ['container'];
        this.driver = options.driver;
        this.now = options.now ?? Date.now;
    }

    private missing(): string {
        return 'No Docker driver is configured';
    }

    async probeCapabilities(): Promise<CapabilityReport> {
        if (!this.driver) {
            return {
                adapterId: this.id,
                kind: this.kind,
                available: false,
                detail: this.missing(),
                capabilities: unavailableCapabilities(this.missing()),
            };
        }

        let probe: DockerProbe;
        try {
            probe = await this.driver.probe();
        } catch (error) {
            const detail = `Docker probe failed: ${errorMessage(error)}`;
            return {
                adapterId: this.id,
                kind: this.kind,
                available: false,
                detail,
                capabilities: unavailableCapabilities(detail),
            };
        }

        if (!probe.available) {
            const detail = probe.detail ?? 'Docker is not reachable';
            return {
                adapterId: this.id,
                kind: this.kind,
                available: false,
                detail,
                capabilities: unavailableCapabilities(detail),
            };
        }

        const capabilities = declaredCapabilities(
            'The Docker driver did not declare this capability for the worker image',
            probe.capabilities,
        );
        capabilities.docker = { supported: true };
        return {
            adapterId: this.id,
            kind: this.kind,
            available: true,
            detail: probe.detail ?? 'Docker is reachable through the injected driver',
            capabilities,
        };
    }

    async createWorker(spec: WorkerCreateSpec): Promise<AdapterResult<WorkerHandle>> {
        if (!this.driver) return unsupported(this.missing());
        try {
            return ok(await this.driver.createWorker(spec));
        } catch (error) {
            return fail('failed', `Docker worker creation failed: ${errorMessage(error)}`);
        }
    }

    async startWorker(handle: WorkerHandle): Promise<AdapterResult<void>> {
        if (!this.driver) return unsupported(this.missing());
        try {
            await this.driver.startWorker(handle);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `Docker worker start failed: ${errorMessage(error)}`);
        }
    }

    async stopWorker(handle: WorkerHandle, options?: StopOptions): Promise<AdapterResult<void>> {
        if (!this.driver) return unsupported(this.missing());
        try {
            await this.driver.stopWorker(handle, options);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `Docker worker stop failed: ${errorMessage(error)}`);
        }
    }

    async exec(
        handle: WorkerHandle,
        command: readonly string[],
        options?: ExecOptions,
    ): Promise<AdapterResult<ExecResult>> {
        if (!this.driver) return unsupported(this.missing());
        try {
            return ok(await this.driver.exec(handle, command, options));
        } catch (error) {
            return fail('failed', `Docker exec failed: ${errorMessage(error)}`);
        }
    }

    async snapshot(handle: WorkerHandle, input?: SnapshotInput): Promise<AdapterResult<Snapshot>> {
        if (!this.driver) return unsupported(this.missing());
        if (!this.driver.snapshot) return unsupported('The Docker driver does not implement snapshots');
        try {
            return ok(await this.driver.snapshot(handle, input));
        } catch (error) {
            return fail('failed', `Docker snapshot failed: ${errorMessage(error)}`);
        }
    }

    async restore(snapshot: Snapshot): Promise<AdapterResult<void>> {
        if (!this.driver) return unsupported(this.missing());
        if (!this.driver.restore) return unsupported('The Docker driver does not implement restore');
        try {
            await this.driver.restore(snapshot);
            return ok(undefined);
        } catch (error) {
            return fail('failed', `Docker restore failed: ${errorMessage(error)}`);
        }
    }

    async rotate(request: RotationRequest): Promise<AdapterResult<RotationResult>> {
        try {
            assertRotationRequest(request);
        } catch (error) {
            return fail('invalid', errorMessage(error));
        }
        if (!this.driver) return unsupported(this.missing());
        if (!this.driver.rotate) {
            return unsupported(
                'The Docker driver does not implement credential rotation; recreating the worker would be required',
            );
        }
        try {
            return ok(await this.driver.rotate(request));
        } catch (error) {
            return fail('failed', `Docker credential rotation failed: ${errorMessage(error)}`);
        }
    }

    async health(): Promise<HealthReport> {
        if (!this.driver) {
            return { adapterId: this.id, ok: false, detail: this.missing(), checkedAt: this.now() };
        }
        if (this.driver.health) {
            try {
                const health = await this.driver.health();
                return {
                    adapterId: this.id,
                    ok: health.ok,
                    detail: health.detail ?? (health.ok ? 'Docker driver is healthy' : 'Docker driver is unhealthy'),
                    checkedAt: this.now(),
                };
            } catch (error) {
                return {
                    adapterId: this.id,
                    ok: false,
                    detail: `Docker health check failed: ${errorMessage(error)}`,
                    checkedAt: this.now(),
                };
            }
        }
        const probe = await this.probeCapabilities();
        return { adapterId: this.id, ok: probe.available, detail: probe.detail, checkedAt: this.now() };
    }
}
