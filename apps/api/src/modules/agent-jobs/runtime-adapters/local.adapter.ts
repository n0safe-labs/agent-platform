/**
 * Local command adapter.
 *
 * Workers are ordinary child processes on the host: no container, no namespace, no Docker. Commands are argv arrays (no
 * shell by default) and every exec is bounded in time and output. Snapshotting captures tool state only; file restore is
 * unsupported, because a local process has no image to rebuild from.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import {
    declaredCapabilities,
    errorMessage,
    fail,
    ok,
    unsupported,
    type AdapterResult,
    type CapabilityReport,
    type CapabilityState,
    type ExecOptions,
    type ExecResult,
    type HealthReport,
    type RuntimeAdapter,
    type StopOptions,
    type WorkerCreateSpec,
    type WorkerHandle,
} from './runtime-adapter';
import { assertRotationRequest, type RotationRequest, type RotationResult } from './secrets';
import { createSnapshot, type Snapshot, type SnapshotInput } from './snapshot';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;
const DEFAULT_STOP_SECONDS = 5;
const PROBE_TIMEOUT_MS = 1_500;

export interface LocalAdapterOptions {
    id?: string;
    aliases?: readonly string[];
    shell?: string;
    cwd?: string;
    env?: Readonly<Record<string, string>>;
    now?: () => number;
}

interface LocalWorker {
    handle: WorkerHandle;
    command: readonly string[];
    cwd: string | undefined;
    env: Readonly<Record<string, string>>;
    status: 'created' | 'running' | 'stopped' | 'failed';
    child: ChildProcess | null;
}

const positive = (value: number | undefined, fallback: number, label: string): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be positive`);
    return value;
};

const nonEmptyCommand = (command: readonly string[] | undefined): readonly string[] | null => {
    if (!Array.isArray(command) || command.length === 0) return null;
    if (command.some((part) => typeof part !== 'string' || part.length === 0)) return null;
    return command;
};

const waitForExit = (child: ChildProcess): Promise<void> =>
    new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
        }
        child.once('exit', () => resolve());
    });

function probeCommand(command: string, args: readonly string[], timeoutMs = PROBE_TIMEOUT_MS): Promise<CapabilityState> {
    return new Promise((resolve) => {
        let settled = false;
        let child: ChildProcess;
        const finish = (state: CapabilityState) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(state);
        };
        const timer = setTimeout(() => {
            child?.kill('SIGKILL');
            finish({ supported: false, reason: `${command} probe timed out after ${timeoutMs}ms` });
        }, timeoutMs);

        try {
            child = spawn(command, [...args], { stdio: 'ignore' });
        } catch (error) {
            finish({ supported: false, reason: `${command} unavailable: ${errorMessage(error)}` });
            return;
        }
        child.once('error', (error) => finish({ supported: false, reason: `${command} unavailable: ${errorMessage(error)}` }));
        child.once('exit', (code, signal) =>
            finish(
                code === 0
                    ? { supported: true }
                    : { supported: false, reason: `${command} probe exited with ${code ?? signal ?? 'no status'}` },
            ),
        );
    });
}

interface BoundedRunOptions {
    timeoutMs: number;
    maxOutputBytes: number;
    cwd?: string;
    env?: Readonly<Record<string, string>>;
}

function runBounded(command: readonly string[], options: BoundedRunOptions): Promise<AdapterResult<ExecResult>> {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        let child: ChildProcess;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const finish = (result: AdapterResult<ExecResult>) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const terminate = (code: 'timeout' | 'output-limit', message: string) => {
            try {
                child?.kill('SIGKILL');
            } catch {
                // The process already exited; the result below is still accurate.
            }
            finish(fail(code, message));
        };

        try {
            child = spawn(command[0], command.slice(1), {
                cwd: options.cwd,
                env: { ...process.env, ...options.env },
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (error) {
            finish(fail('failed', `Command could not start: ${errorMessage(error)}`));
            return;
        }

        timer = setTimeout(() => terminate('timeout', `Command timed out after ${options.timeoutMs}ms`), options.timeoutMs);
        child.stdout?.on('data', (chunk: Buffer) => {
            stdoutBytes += chunk.length;
            if (stdoutBytes > options.maxOutputBytes) {
                terminate('output-limit', `stdout exceeded ${options.maxOutputBytes} bytes`);
                return;
            }
            stdout.push(chunk);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            stderrBytes += chunk.length;
            if (stderrBytes > options.maxOutputBytes) {
                terminate('output-limit', `stderr exceeded ${options.maxOutputBytes} bytes`);
                return;
            }
            stderr.push(chunk);
        });
        child.once('error', (error) => finish(fail('failed', `Command failed: ${errorMessage(error)}`)));
        child.once('close', (code) =>
            finish(
                ok({
                    exitCode: code ?? -1,
                    stdout: Buffer.concat(stdout).toString('utf8'),
                    stderr: Buffer.concat(stderr).toString('utf8'),
                    durationMs: Date.now() - startedAt,
                }),
            ),
        );
    });
}

export class LocalRuntimeAdapter implements RuntimeAdapter {
    readonly id: string;
    readonly kind = 'local' as const;
    readonly aliases: readonly string[];

    private readonly shell: string;
    private readonly cwd: string | undefined;
    private readonly env: Readonly<Record<string, string>>;
    private readonly now: () => number;
    private readonly workers = new Map<string, LocalWorker>();
    private sequence = 0;

    constructor(options: LocalAdapterOptions = {}) {
        this.id = options.id ?? 'local';
        this.aliases = options.aliases ?? ['host', 'process'];
        this.shell = options.shell ?? process.env.SHELL ?? '/bin/sh';
        this.cwd = options.cwd;
        this.env = options.env ?? {};
        this.now = options.now ?? Date.now;
    }

    async probeCapabilities(): Promise<CapabilityReport> {
        const [git, shell] = await Promise.all([
            probeCommand('git', ['--version']),
            probeCommand(this.shell, ['-c', 'exit 0']),
        ]);
        const capabilities = declaredCapabilities('No capability connector is available', {
            git,
            shell,
            browser: { supported: false, reason: 'No browser automation is configured for local workers' },
            mcp: { supported: false, reason: 'No MCP connector is configured for local workers' },
            docker: { supported: false, reason: 'The local adapter does not use Docker' },
        });
        return {
            adapterId: this.id,
            kind: this.kind,
            available: shell.supported,
            detail: shell.supported
                ? `Local command workers via ${this.shell}${git.supported ? ' (git available)' : ' (git unavailable)'}`
                : `No usable shell at ${this.shell}${shell.reason ? `: ${shell.reason}` : ''}`,
            capabilities,
        };
    }

    async createWorker(spec: WorkerCreateSpec): Promise<AdapterResult<WorkerHandle>> {
        if (typeof spec?.jobId !== 'string' || spec.jobId.trim() === '') {
            return fail('invalid', 'Local worker needs a non-empty job id');
        }
        const command = nonEmptyCommand(spec.command);
        if (!command) return fail('invalid', 'Local worker needs a non-empty command argv');
        if (spec.env && typeof spec.env !== 'object') return fail('invalid', 'Local worker env must be an object');
        if (spec.cwd !== undefined && typeof spec.cwd !== 'string') return fail('invalid', 'Local worker cwd must be a string');

        const handle: WorkerHandle = {
            workerId: `local-${++this.sequence}`,
            adapterId: this.id,
            jobId: spec.jobId,
            image: spec.image,
            createdAt: this.now(),
        };
        this.workers.set(handle.workerId, {
            handle,
            command,
            cwd: spec.cwd ?? this.cwd,
            env: spec.env ?? {},
            status: 'created',
            child: null,
        });
        return ok(handle);
    }

    async startWorker(handle: WorkerHandle): Promise<AdapterResult<void>> {
        const worker = this.workers.get(handle?.workerId);
        if (!worker) return fail('not-found', `Local worker ${handle?.workerId ?? '(missing)'} is not managed by ${this.id}`);
        if (worker.status === 'running') return ok(undefined);

        try {
            const child = spawn(worker.command[0], worker.command.slice(1), {
                cwd: worker.cwd,
                env: { ...process.env, ...this.env, ...worker.env },
                stdio: 'ignore',
            });
            worker.child = child;
            worker.status = 'running';
            child.once('exit', () => {
                if (worker.child === child) {
                    worker.child = null;
                    if (worker.status === 'running') worker.status = 'stopped';
                }
            });
            await new Promise<void>((resolve, reject) => {
                child.once('spawn', () => resolve());
                child.once('error', (error) => reject(error));
            });
            return ok(undefined);
        } catch (error) {
            worker.status = 'failed';
            worker.child = null;
            return fail('failed', `Local worker failed to start: ${errorMessage(error)}`);
        }
    }

    async stopWorker(handle: WorkerHandle, options: StopOptions = {}): Promise<AdapterResult<void>> {
        const worker = this.workers.get(handle?.workerId);
        if (!worker) return fail('not-found', `Local worker ${handle?.workerId ?? '(missing)'} is not managed by ${this.id}`);
        if (worker.status !== 'running' || !worker.child) {
            worker.status = 'stopped';
            return ok(undefined);
        }

        const timeoutSeconds = options.timeoutSeconds ?? DEFAULT_STOP_SECONDS;
        if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) {
            return fail('invalid', 'Stop timeout must be a non-negative number of seconds');
        }
        const child = worker.child;
        const exited = waitForExit(child);
        try {
            child.kill('SIGTERM');
        } catch {
            // Already gone; waiting below returns immediately.
        }
        const killer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            } catch {
                // Already gone.
            }
        }, timeoutSeconds * 1000);
        await exited;
        clearTimeout(killer);
        worker.status = 'stopped';
        worker.child = null;
        return ok(undefined);
    }

    async exec(
        handle: WorkerHandle,
        command: readonly string[],
        options: ExecOptions = {},
    ): Promise<AdapterResult<ExecResult>> {
        const worker = this.workers.get(handle?.workerId);
        if (!worker) return fail('not-found', `Local worker ${handle?.workerId ?? '(missing)'} is not managed by ${this.id}`);
        if (worker.status !== 'running') return fail('unavailable', `Local worker ${handle.workerId} is not running`);
        const argv = nonEmptyCommand(command);
        if (!argv) return fail('invalid', 'Exec needs a non-empty command argv');

        let timeoutMs: number;
        let maxOutputBytes: number;
        try {
            timeoutMs = positive(options.timeoutMs, DEFAULT_TIMEOUT_MS, 'Exec timeout');
            maxOutputBytes = positive(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, 'Exec max output');
        } catch (error) {
            return fail('invalid', errorMessage(error));
        }
        return runBounded(argv, {
            timeoutMs,
            maxOutputBytes,
            cwd: options.cwd ?? worker.cwd,
            env: { ...this.env, ...worker.env, ...options.env },
        });
    }

    async snapshot(handle: WorkerHandle, input: SnapshotInput = {}): Promise<AdapterResult<Snapshot>> {
        const worker = this.workers.get(handle?.workerId);
        if (!worker) return fail('not-found', `Local worker ${handle?.workerId ?? '(missing)'} is not managed by ${this.id}`);
        try {
            const snapshot = createSnapshot({
                metadata: {
                    id: `snapshot-${handle.workerId}-${this.now()}`,
                    jobId: handle.jobId,
                    workerId: handle.workerId,
                    adapterId: this.id,
                    image: input.image ?? handle.image ?? null,
                    createdAt: this.now(),
                    files: 0,
                    bytes: 0,
                },
                toolState: input.toolState ?? { shell: { cwd: worker.cwd } },
            });
            return ok(snapshot);
        } catch (error) {
            return fail('failed', `Local snapshot failed: ${errorMessage(error)}`);
        }
    }

    async restore(snapshot: Snapshot): Promise<AdapterResult<void>> {
        void snapshot;
        return unsupported(
            'Local workers cannot restore file state; a local process has no image to rebuild from',
            'Recreate the worker and re-seed its workspace instead.',
        );
    }

    async rotate(request: RotationRequest): Promise<AdapterResult<RotationResult>> {
        try {
            assertRotationRequest(request);
        } catch (error) {
            return fail('invalid', errorMessage(error));
        }
        return unsupported(
            'Local workers read their environment when they start; rotating credentials needs a restart',
            'Restart the local worker with the new environment, or inject a credential broker.',
        );
    }

    async health(): Promise<HealthReport> {
        const shell = await probeCommand(this.shell, ['-c', 'exit 0']);
        return {
            adapterId: this.id,
            ok: shell.supported,
            detail: shell.supported ? `Local shell ${this.shell} is responsive` : shell.reason ?? 'Local shell probe failed',
            checkedAt: this.now(),
        };
    }
}
