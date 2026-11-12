/**
 * Validation of result artifacts before they are applied to a clean checkout.
 *
 * Agent output is untrusted. Anything that could escape the workspace, contain
 * NUL bytes, or masquerade as a host path is rejected here, not applied.
 */

export interface ArtifactFile {
    /** Repository-relative path. */
    path: string;
    content: string;
}

export interface ArtifactValidationResult {
    accepted: ArtifactFile[];
    rejected: Array<{ path: string; reason: string }>;
}

const MAX_PATH_LENGTH = 4096;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** A path is safe only if it is relative, normalized and stays inside the repo. */
export function validateArtifactPath(path: string): { ok: boolean; reason?: string } {
    if (!path || path.length === 0) return { ok: false, reason: 'empty path' };
    if (path.length > MAX_PATH_LENGTH) return { ok: false, reason: 'path too long' };
    if (path.includes('\0')) return { ok: false, reason: 'nul byte in path' };
    if (path.includes('\\')) return { ok: false, reason: 'backslash in path' };
    if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return { ok: false, reason: 'absolute path' };
    const segments = path.split('/');
    if (segments.some((segment) => segment === '..')) return { ok: false, reason: 'path traversal' };
    if (segments.some((segment) => segment === '' || segment === '.')) {
        return { ok: false, reason: 'unnormalized path' };
    }
    return { ok: true };
}

/** True only when `target` is strictly inside `base`. */
export function isPathInside(base: string, target: string): boolean {
    const normalizedBase = base.replace(/\/+$/, '');
    const normalizedTarget = target.replace(/\/+$/, '');
    return normalizedTarget.startsWith(`${normalizedBase}/`);
}

export function validateArtifact(files: readonly ArtifactFile[]): ArtifactValidationResult {
    const accepted: ArtifactFile[] = [];
    const rejected: Array<{ path: string; reason: string }> = [];
    const seen = new Set<string>();

    for (const file of files) {
        const check = validateArtifactPath(file.path);
        if (!check.ok) {
            rejected.push({ path: file.path, reason: check.reason ?? 'invalid path' });
            continue;
        }
        if (seen.has(file.path)) {
            rejected.push({ path: file.path, reason: 'duplicate path' });
            continue;
        }
        if (Buffer.byteLength(file.content, 'utf8') > MAX_FILE_BYTES) {
            rejected.push({ path: file.path, reason: 'file too large' });
            continue;
        }
        seen.add(file.path);
        accepted.push(file);
    }

    return { accepted, rejected };
}

// -----------------------------------------------------------------------------
// Change-set validation (git raw diff entries)
//
// The controller recomputes the change set itself from the patch it applied to a
// clean checkout, so nothing here trusts worker-supplied metadata.
// -----------------------------------------------------------------------------

export interface ChangeEntry {
    /** Git status letter: A (added), M (modified), D (deleted), T (type change)... */
    status: string;
    oldMode: string;
    newMode: string;
    path: string;
    /** Size in bytes of the new blob (undefined for deletions). */
    size?: number;
}

export interface ChangeSetValidation {
    ok: boolean;
    rejected: Array<{ path: string; reason: string }>;
}

const ALLOWED_FILE_MODES = new Set(['100644', '100755', '000000']);
/** Directories the agent may never write (workspace scaffolding / repo internals / CI). */
// A `name/` entry also matches the bare path `name`, which is how a single file (`.gitlab-ci.yml`) is protected.
const PROTECTED_PREFIXES = ['.scope/', '.repos/', '.github/workflows/', '.gitlab-ci.yml/', '.gitlab/ci/'];

function isGitInternalSegment(segment: string): boolean {
    const lowered = segment.toLowerCase();
    // `.git` (case-insensitive) and NTFS/HFS lookalikes such as `git~1`, `.git.`, `.git `.
    return lowered === '.git' || /^\.git[. ]*$/.test(lowered) || lowered === 'git~1' || lowered === '.gitmodules';
}

export function validateChangeSet(
    entries: readonly ChangeEntry[],
    limits: { maxFileBytes: number; maxFiles?: number } = { maxFileBytes: MAX_FILE_BYTES },
): ChangeSetValidation {
    const rejected: Array<{ path: string; reason: string }> = [];
    const maxFiles = limits.maxFiles ?? 2000;

    if (entries.length > maxFiles) {
        rejected.push({ path: '*', reason: `too many changed files (${entries.length} > ${maxFiles})` });
    }

    for (const entry of entries) {
        const pathCheck = validateArtifactPath(entry.path);
        if (!pathCheck.ok) {
            rejected.push({ path: entry.path, reason: pathCheck.reason ?? 'invalid path' });
            continue;
        }
        if (entry.path.split('/').some(isGitInternalSegment)) {
            rejected.push({ path: entry.path, reason: 'git metadata path' });
            continue;
        }
        if (PROTECTED_PREFIXES.some((prefix) => entry.path === prefix.slice(0, -1) || entry.path.startsWith(prefix))) {
            rejected.push({ path: entry.path, reason: 'protected path' });
            continue;
        }
        if (!ALLOWED_FILE_MODES.has(entry.newMode) || !ALLOWED_FILE_MODES.has(entry.oldMode === '000000' ? '000000' : entry.oldMode)) {
            // 120000 = symlink, 160000 = submodule/gitlink, 040000 = tree.
            rejected.push({ path: entry.path, reason: `unsupported file mode ${entry.newMode} (symlinks and submodules are rejected)` });
            continue;
        }
        if (entry.size !== undefined && entry.size > limits.maxFileBytes) {
            rejected.push({ path: entry.path, reason: `file too large (${entry.size} bytes)` });
        }
    }

    return { ok: rejected.length === 0, rejected };
}

/** Parse `git diff --raw -z --no-renames --abbrev=40` output into entries. */
export function parseRawDiff(raw: string): ChangeEntry[] {
    const parts = raw.split('\0');
    const entries: ChangeEntry[] = [];
    for (let i = 0; i < parts.length; i += 2) {
        const meta = parts[i];
        const path = parts[i + 1];
        if (!meta || path === undefined) break;
        const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/.exec(meta);
        if (!match) {
            // Unparseable output must fail closed, not be skipped.
            entries.push({ status: '?', oldMode: '?', newMode: '?', path: path || meta });
            continue;
        }
        entries.push({ status: match[5], oldMode: match[1], newMode: match[2], path });
    }
    return entries;
}

export interface ChangedFile {
    path: string;
    status: 'added' | 'modified' | 'deleted';
    additions: number;
    deletions: number;
    binary: boolean;
}

/**
 * Per-file summary from `git diff --numstat -z --no-renames` joined with the raw entries (which carry the status).
 * Binary files report `-` counts. Bounded: a huge change lists its first files only (the total stays exact).
 */
export function summarizeChanges(numstatZ: string, entries: ReadonlyArray<{ oldMode: string; newMode: string; path: string }>, limit = 200): { files: ChangedFile[]; total: number } {
    const status = new Map(entries.map((entry) => [entry.path, entry.oldMode === '000000' ? 'added' : entry.newMode === '000000' ? 'deleted' : 'modified'] as const));
    const files: ChangedFile[] = [];
    let total = 0;
    for (const record of numstatZ.split('\0')) {
        const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(record);
        if (!match) continue;
        total += 1;
        if (files.length >= limit) continue;
        const binary = match[1] === '-';
        files.push({ path: match[3], status: status.get(match[3]) ?? 'modified', additions: binary ? 0 : Number(match[1]), deletions: binary ? 0 : Number(match[2]), binary });
    }
    return { files, total };
}
