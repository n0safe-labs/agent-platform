import { execFile } from 'child_process';
import { redactSecrets } from '@/core/agent-runtime/utils/redaction';

export interface GitRunOptions {
    cwd?: string;
    /** Extra environment (e.g. an auth header config). Values listed in `secrets` are redacted from errors. */
    env?: Record<string, string>;
    secrets?: readonly string[];
    input?: Buffer | string;
    maxBuffer?: number;
    timeoutMs?: number;
}

export class GitError extends Error {
    constructor(
        message: string,
        readonly exitCode: number | null,
    ) {
        super(message);
        this.name = 'GitError';
    }
}

/**
 * Run git with a minimal, explicit environment. The controller's own environment
 * (which may hold tokens) is never inherited; hooks, prompts, system/global config
 * and askpass helpers are disabled.
 */
export function runGit(args: readonly string[], options: GitRunOptions = {}): Promise<Buffer> {
    const env: Record<string, string> = {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: options.cwd ?? '/tmp',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ASKPASS: '/bin/true',
        LC_ALL: 'C',
        ...options.env,
    };
    return new Promise((resolve, reject) => {
        const child = execFile(
            'git',
            ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.file.allow=user', ...args],
            {
                cwd: options.cwd,
                env,
                encoding: 'buffer',
                maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
                timeout: options.timeoutMs ?? 5 * 60 * 1000,
            },
            (error, stdout, stderr) => {
                if (error) {
                    const detail = redactSecrets(stderr.toString('utf8') || error.message, options.secrets ?? []);
                    const exitCode = typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : null;
                    reject(new GitError(`git ${args[0]} failed: ${detail.slice(0, 1000)}`, exitCode));
                    return;
                }
                resolve(stdout);
            },
        );
        if (options.input !== undefined) {
            child.stdin?.end(options.input);
        }
    });
}

export async function gitText(args: readonly string[], options: GitRunOptions = {}): Promise<string> {
    return (await runGit(args, options)).toString('utf8').trim();
}

/** Build the env that authenticates git over HTTPS for one host without persisting anything on disk. */
export function httpAuthEnv(webUrl: string, token: string, username = 'x-access-token'): { env: Record<string, string>; secrets: string[] } {
    const encoded = Buffer.from(`${username}:${token}`).toString('base64');
    const origin = new URL(webUrl).origin;
    return {
        env: {
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: `http.${origin}/.extraheader`,
            GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${encoded}`,
        },
        secrets: [token, encoded],
    };
}

/** Tar a directory (optionally forcing ownership) into memory. */
export function tarDirectory(dir: string, ownerUid?: number): Promise<Buffer> {
    const owner = ownerUid !== undefined ? [`--owner=${ownerUid}`, `--group=${ownerUid}`] : [];
    return new Promise((resolve, reject) => {
        execFile(
            'tar',
            ['-C', dir, ...owner, '-cf', '-', '.'],
            { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 * 1024 },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
    });
}
