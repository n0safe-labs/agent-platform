// Example knowledge plugin (index mode): indexes the .md files of a local folder.
//
// Each source is one folder (the "folder" source setting, an absolute path on the controller's machine). `sync` yields
// every markdown file as a document and the platform keeps a searchable copy; `read` returns one file in full.
// Plain ES module, only Node built-ins (so it also installs as a single file over URL + SHA-256).
//
// Security: the folder path comes from an administrator, but document uris come from the platform and ultimately from
// whatever an agent asks for, so every uri is resolved against the folder and refused if it escapes it (.., absolute
// paths, symlinks pointing out). Symlinks are never followed while walking. Files over 1 MB are skipped.
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_FILES = 5000;

/** True for names we index. */
export function isMarkdown(name) {
    return /\.md$/i.test(name) && !name.startsWith('.');
}

/**
 * Resolves `uri` (a path relative to the folder, with forward slashes) to an absolute path, or returns null when it
 * is empty, absolute, contains NUL, or leaves the folder. Pure string logic: no file system access.
 */
export function resolveInside(root, uri) {
    if (typeof uri !== 'string' || !uri || uri.includes('\0') || isAbsolute(uri) || /^[A-Za-z]:/.test(uri)) return null;
    const base = resolve(root);
    const target = resolve(base, uri);
    const rel = relative(base, target);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null;
    return target;
}

/** The first `# Heading` of the document, else the file name without its extension. */
export function titleOf(body, uri) {
    const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(body);
    if (heading) return heading[1].slice(0, 200);
    const name = uri.split('/').pop() ?? uri;
    return name.replace(/\.md$/i, '');
}

export function toDocument(uri, body, updatedAt) {
    return { uri, title: titleOf(body, uri), body, updatedAt, tags: uri.includes('/') ? [uri.split('/')[0]] : undefined };
}

async function folderOf(source) {
    const folder = typeof source?.folder === 'string' ? source.folder.trim() : '';
    if (!folder || !isAbsolute(folder)) throw new Error('The "folder" setting must be an absolute path');
    return realpath(folder);
}

/** Every markdown file below `root` (relative uris), skipping hidden entries and symlinks. */
export async function* walk(root, dir = root, state = { count: 0 }) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(root, full, state);
        else if (entry.isFile() && isMarkdown(entry.name)) {
            if (++state.count > MAX_FILES) return;
            yield relative(root, full).split(sep).join('/');
        }
    }
}

export default {
    manifest: {
        id: 'markdown-folder',
        kind: 'knowledge',
        name: 'Markdown folder',
        description: 'Indexes the .md files of a folder on the controller machine (runbooks, ADRs, a docs checkout).',
        version: '1.0.0',
        sdk: 2,
        config: [],
        sourceConfig: [
            {
                type: 'text',
                key: 'folder',
                label: 'Folder',
                required: true,
                maxLength: 500,
                pattern: '/.*',
                patternHint: 'An absolute path, e.g. /srv/runbooks',
                help: 'Every .md file below it is indexed (files over 1 MB and symlinks are skipped).',
            },
        ],
    },

    async check(ctx, source) {
        if (!source) return { ready: true, detail: 'Add a source to point it at a folder.' };
        try {
            const root = await folderOf(source);
            if (!(await stat(root)).isDirectory()) return { ready: false, detail: 'The path is not a folder' };
            let count = 0;
            for await (const _ of walk(root)) count++;
            return { ready: true, detail: `${count} markdown file(s) found` };
        } catch (error) {
            return { ready: false, detail: error instanceof Error ? error.message : String(error) };
        }
    },

    async *sync(ctx, source, options) {
        const root = await folderOf(source);
        const since = options?.since ? Date.parse(options.since) : NaN;
        for await (const uri of walk(root)) {
            const path = resolveInside(root, uri);
            if (!path) continue;
            const info = await lstat(path);
            if (info.size > MAX_FILE_BYTES) {
                ctx.logger.warn(`markdown-folder: skipping ${uri} (${info.size} bytes, over 1 MB)`);
                continue;
            }
            if (!Number.isNaN(since) && info.mtimeMs <= since) continue;
            yield toDocument(uri, await readFile(path, 'utf8'), info.mtime.toISOString());
        }
    },

    async read(ctx, source, uri) {
        const root = await folderOf(source);
        const path = resolveInside(root, uri);
        if (!path || !isMarkdown(uri.split('/').pop() ?? '')) return null;
        try {
            // The real path must still be inside the real folder (a symlink could point out).
            const real = await realpath(path);
            if (!resolveInside(root, relative(root, real))) return null;
            const info = await stat(real);
            if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
            return toDocument(uri, await readFile(real, 'utf8'), info.mtime.toISOString());
        } catch {
            return null;
        }
    },
};
