import type Docker from 'dockerode';
import { Writable } from 'stream';
import type { WorkerExecOptions, WorkerExecResult } from './worker-runtime.interface';

/**
 * Run a command in a container with strictly bounded output. Shared by the Docker
 * and Swarm runtimes so both use the same, tested exec path.
 */
export async function execInContainer(
    docker: Docker,
    containerId: string,
    command: string[],
    options: WorkerExecOptions = {},
): Promise<WorkerExecResult> {
    const maxStdout = options.maxStdoutBytes ?? 8 * 1024 * 1024;
    const maxStderr = 64 * 1024;
    const exec = await docker.getContainer(containerId).exec({
        Cmd: command,
        AttachStdout: true,
        AttachStderr: true,
        WorkingDir: options.workingDir,
        Env: options.env ? Object.entries(options.env).map(([key, value]) => `${key}=${value}`) : undefined,
    });
    // No connection upgrade (hijack): it is not reliable across Bun versions; the multiplexed
    // stream is delivered over a plain response instead.
    const stream = await exec.start({ Detach: false, Tty: false });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';
    let overflow = false;

    const stdout = new Writable({
        write(chunk: Buffer, _encoding, callback) {
            stdoutBytes += chunk.length;
            if (stdoutBytes > maxStdout) {
                overflow = true;
            } else {
                stdoutChunks.push(chunk);
            }
            callback();
        },
    });
    const stderrSink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
            if (stderr.length < maxStderr) stderr += chunk.toString('utf8');
            callback();
        },
    });
    docker.modem.demuxStream(stream, stdout, stderrSink);

    await new Promise<void>((resolve, reject) => {
        const timer = options.timeoutMs
            ? setTimeout(() => {
                  stream.destroy();
                  reject(new Error(`exec timed out after ${options.timeoutMs}ms`));
              }, options.timeoutMs)
            : undefined;
        stream.on('end', () => {
            if (timer) clearTimeout(timer);
            resolve();
        });
        stream.on('error', (error: Error) => {
            if (timer) clearTimeout(timer);
            reject(error);
        });
    });

    if (overflow) {
        throw new Error(`exec output exceeded the ${maxStdout} byte limit`);
    }
    const inspected = await exec.inspect();
    return { exitCode: inspected.ExitCode ?? -1, stdout: Buffer.concat(stdoutChunks), stderr };
}
