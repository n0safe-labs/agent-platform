// File edit snapshots: before a write, replace, patch or delete the previous content of each file is kept once, bounded in
// count and bytes, for the rest of the run. The agent can restore all of the backups or a named few before it finishes;
// the card tells people what is recoverable. Backups live in memory: they follow the run, never the workspace.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export const DEFAULT_SNAPSHOT_LIMITS = { maxFiles: 40, maxFileBytes: 262_144, maxTotalBytes: 4 * 1024 * 1024 };

/** `AGENT_EDIT_SNAPSHOTS=0` turns the feature off; the limits bound one run's memory. */
export function readSnapshotConfig(env = process.env) {
    return {
        enabled: String(env.AGENT_EDIT_SNAPSHOTS ?? '').trim() !== '0',
        maxFiles: int(env.AGENT_SNAPSHOT_FILES, 1, 500, DEFAULT_SNAPSHOT_LIMITS.maxFiles),
        maxFileBytes: int(env.AGENT_SNAPSHOT_FILE_BYTES, 1_024, 4 * 1024 * 1024, DEFAULT_SNAPSHOT_LIMITS.maxFileBytes),
        maxTotalBytes: int(env.AGENT_SNAPSHOT_TOTAL_BYTES, 1_024, 64 * 1024 * 1024, DEFAULT_SNAPSHOT_LIMITS.maxTotalBytes),
    };
}

/** The tool the loop offers once the run has backups: all files, or the ones the model names. */
export const RESTORE_FILES = {
    type: 'function',
    function: {
        name: 'restore_files',
        description:
            'Undo file changes made in this run from the backups taken before each write. Call it with no arguments to restore every backed-up file, or with paths to restore only those. ' +
            'Use it to back out a change that made things worse before finishing; then say what you reverted and why.',
        parameters: { type: 'object', properties: { paths: { type: 'array', maxItems: 40, items: { type: 'string' }, description: 'Repository-relative paths; omit to restore every backup.' } } },
    },
};

export class EditSnapshots {
    constructor({ root, maxFiles = DEFAULT_SNAPSHOT_LIMITS.maxFiles, maxFileBytes = DEFAULT_SNAPSHOT_LIMITS.maxFileBytes, maxTotalBytes = DEFAULT_SNAPSHOT_LIMITS.maxTotalBytes, clock = Date.now } = {}) {
        this.root = path.resolve(root ?? process.cwd());
        this.maxFiles = maxFiles;
        this.maxFileBytes = maxFileBytes;
        this.maxTotalBytes = maxTotalBytes;
        this.clock = clock;
        this.files = new Map();
        this.totalBytes = 0;
        this.skipped = [];
    }

    size() {
        return this.files.size;
    }

    /** One backup per file, taken before the first change to it. Bounded: a file that does not fit is reported, not stored. */
    async capture(resolved, relative) {
        if (this.files.has(relative)) return { stored: false, reason: 'already' };
        if (this.files.size >= this.maxFiles) {
            this.note(relative, 'files');
            return { stored: false, reason: 'files' };
        }
        let content;
        let existed = true;
        try {
            const info = await stat(resolved);
            if (!info.isFile()) return { stored: false, reason: 'not-a-file' };
            if (info.size > this.maxFileBytes) {
                this.note(relative, 'bytes');
                return { stored: false, reason: 'bytes' };
            }
            content = await readFile(resolved, 'utf8');
            if (content.includes('\0')) return { stored: false, reason: 'binary' };
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                this.note(relative, 'unreadable');
                return { stored: false, reason: 'unreadable' };
            }
            existed = false;
            content = null;
        }
        const bytes = content === null ? 0 : Buffer.byteLength(content);
        if (this.totalBytes + bytes > this.maxTotalBytes) {
            this.note(relative, 'total');
            return { stored: false, reason: 'total' };
        }
        this.files.set(relative, { relative, content, bytes, existed, at: this.clock() });
        this.totalBytes += bytes;
        return { stored: true, bytes, existed };
    }

    note(relative, reason) {
        this.skipped.push({ path: relative, reason });
        if (this.skipped.length > 20) this.skipped.shift();
    }

    entries() {
        return [...this.files.values()].map(({ relative, bytes, existed, at }) => ({ path: relative, bytes, existed, at }));
    }

    /** Restores the named paths (or all). A path outside the workspace is refused, never followed. */
    async restore(paths = null) {
        const selected = Array.isArray(paths) && paths.length ? paths.map((entry) => String(entry).trim()).filter(Boolean) : [...this.files.keys()];
        const restored = [];
        const missing = [];
        const failed = [];
        for (const relative of selected) {
            const entry = this.files.get(relative);
            if (!entry) {
                missing.push(relative);
                continue;
            }
            const resolved = path.resolve(this.root, relative);
            if (resolved !== this.root && !resolved.startsWith(`${this.root}${path.sep}`)) {
                failed.push(relative);
                continue;
            }
            try {
                if (entry.existed) {
                    await mkdir(path.dirname(resolved), { recursive: true });
                    await writeFile(resolved, entry.content ?? '');
                } else {
                    await rm(resolved, { force: true });
                }
                restored.push(relative);
            } catch {
                failed.push(relative);
            }
        }
        return { restored, missing, failed };
    }

    snapshot() {
        return {
            files: this.entries(),
            totalBytes: this.totalBytes,
            limits: { files: this.maxFiles, fileBytes: this.maxFileBytes, totalBytes: this.maxTotalBytes },
            skipped: [...this.skipped],
        };
    }

    card() {
        if (!this.files.size) return null;
        const rows = this.entries().map((entry) => [entry.path, entry.existed ? 'modified' : 'created', String(entry.bytes), new Date(entry.at).toISOString().slice(11, 19)]);
        return {
            key: 'edit-snapshots',
            title: 'File edit snapshots',
            tone: 'info',
            body: `${this.files.size} file${this.files.size === 1 ? '' : 's'} backed up before the first change (${Math.round(this.totalBytes / 1024)}KB). \`restore_files\` can undo all of them or a named few before the run finishes.${this.skipped.length ? ` ${this.skipped.length} file(s) were too large or over the limit and are not backed up.` : ''}\n\n\`\`\`agent-edit-snapshots\n${JSON.stringify(this.snapshot())}\n\`\`\``,
            table: { columns: ['Path', 'Status', 'Bytes', 'At'], rows },
            facts: [
                { label: 'Backed up', value: String(this.files.size) },
                { label: 'Size', value: `${Math.round(this.totalBytes / 1024)}KB` },
            ],
        };
    }
}

/** What the model is told after a restore: what went back, and what it named but was never backed up. */
export function restoreAck({ restored = [], missing = [], failed = [] } = {}) {
    const parts = [restored.length ? `Restored ${restored.length} file${restored.length === 1 ? '' : 's'}: ${restored.join(', ')}.` : 'Nothing was restored.'];
    if (missing.length) parts.push(`Not backed up in this run: ${missing.join(', ')}.`);
    if (failed.length) parts.push(`Could not restore: ${failed.join(', ')}.`);
    return parts.join(' ');
}

// One store per workspace root, so a run's tools and its loop share backups even when the tool table is re-wrapped by a
// style. Bounded: a process handles one job, and tests use a distinct tmp root per case.
const stores = new Map();
export function snapshotStoreFor(root, { env = process.env } = {}) {
    const config = readSnapshotConfig(env);
    if (!config.enabled) return null;
    const key = `${path.resolve(root)}|${config.maxFiles}|${config.maxFileBytes}|${config.maxTotalBytes}`;
    if (!stores.has(key)) {
        if (stores.size >= 32) stores.delete(stores.keys().next().value);
        stores.set(key, new EditSnapshots({ root, ...config }));
    }
    return stores.get(key);
}
