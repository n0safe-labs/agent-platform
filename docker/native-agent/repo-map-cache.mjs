// Repo-map caching for the loop: a repo_map result is reused while the base commit, the file count and the number of
// writes since it was built stay the same. Read-only; the loop owns the tool dispatch and the write counter.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SKIP_DIRS } from './repo-intel.mjs';

const MAX_COUNTED_FILES = 20_000;

/** A small bounded cache: `lookup(key, fingerprint, build)` builds only on a miss or when the fingerprint moved. */
export function createRepoMapCache({ limit = 4 } = {}) {
    const entries = new Map();
    return {
        async lookup(key, fingerprint, build) {
            const hit = entries.get(key);
            if (hit && hit.fingerprint === fingerprint) return { value: hit.value, cached: true };
            const value = await build();
            entries.delete(key);
            entries.set(key, { fingerprint, value });
            while (entries.size > Math.max(1, limit)) entries.delete(entries.keys().next().value);
            return { value, cached: false };
        },
        clear() {
            entries.clear();
        },
        get size() {
            return entries.size;
        },
    };
}

const gitHead = (root) => new Promise((resolve) => {
    const child = execFile('git', ['rev-parse', 'HEAD'], { cwd: root, timeout: 5_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout) => {
        resolve(error ? '' : String(stdout ?? '').trim().slice(0, 64));
    });
    child.stdin?.end();
});

/** Files under the workspace, skipping VCS/dependency/build folders and symlinks; capped so the stamp stays cheap. */
export async function countWorkspaceFiles(root, { max = MAX_COUNTED_FILES } = {}) {
    let count = 0;
    async function walk(relative) {
        if (count >= max) return;
        let listing;
        try {
            listing = await fs.readdir(relative === '.' ? root : path.join(root, relative), { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of listing) {
            if (count >= max) return;
            if (entry.name === '.git' || SKIP_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) await walk(relative === '.' ? entry.name : `${relative}/${entry.name}`);
            else if (entry.isFile()) count += 1;
        }
    }
    await walk('.');
    return count;
}

/**
 * The freshness stamp of a repo map: base commit, file count and writes the agent has made. Injectable for tests;
 * a failure in either probe still yields a usable stamp ('', 0, writes).
 */
export async function repoMapFingerprint(root, { writes = 0, head = gitHead, count = countWorkspaceFiles } = {}) {
    let commit = '';
    let files = 0;
    try { commit = await head(root); } catch { commit = ''; }
    try { files = await count(root); } catch { files = 0; }
    return `${commit || 'nogit'}:${files}:${Math.max(0, Number(writes) || 0)}`;
}
