/**
 * Tool output, understood. The agent's tools return plain text; the session is easier to read when a search is grouped
 * by file, a diff is coloured, a command looks like a terminal and a file has line numbers. These are pure functions
 * over that text (nothing here knows about React) and every one falls back to "no structure" instead of guessing:
 * a view only appears when the text really has the shape.
 */

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
export const stripAnsi = (value: string): string => value.replace(ANSI, '');

export type SearchMatch = { line: number; text: string };
export type SearchGroup = { path: string; matches: SearchMatch[] };

/** `path:line:text` lines (ripgrep -n and grep -rn), grouped by file in the order they first appear. */
export function parseSearch(output: string): SearchGroup[] | null {
    const groups = new Map<string, SearchMatch[]>();
    let parsed = 0;
    const rows = stripAnsi(output).split(/\r?\n/).filter((row) => row.trim() && row !== '--');
    for (const row of rows) {
        const found = /^(.+?):(\d+):(.*)$/.exec(row);
        if (!found) continue;
        parsed += 1;
        const list = groups.get(found[1]) ?? [];
        list.push({ line: Number(found[2]), text: found[3] });
        groups.set(found[1], list);
    }
    // Mostly something else (an error message, a plain list): do not pretend it is search output.
    if (!parsed || parsed < rows.length * 0.6) return null;
    return [...groups.entries()].map(([path, matches]) => ({ path, matches }));
}

export type DiffLine = { kind: 'file' | 'hunk' | 'add' | 'del' | 'ctx' | 'meta'; text: string };

/** A unified diff (git diff), line by line; null when the text is not one. */
export function parseDiff(output: string): { lines: DiffLine[]; files: number; additions: number; deletions: number } | null {
    const rows = stripAnsi(output).split(/\r?\n/);
    if (!rows.some((row) => /^diff --git |^@@ .* @@/.test(row))) return null;
    const lines: DiffLine[] = [];
    let files = 0;
    let additions = 0;
    let deletions = 0;
    let inHunk = false;
    for (const row of rows) {
        if (/^diff --git /.test(row)) {
            files += 1;
            inHunk = false;
            lines.push({ kind: 'file', text: row.replace(/^diff --git a\/(.+?) b\/.+$/, '$1') });
        } else if (/^@@ /.test(row)) {
            inHunk = true;
            lines.push({ kind: 'hunk', text: row });
        } else if (!inHunk) {
            // index, ---, +++, mode lines: file headers, not content.
            if (row) lines.push({ kind: 'meta', text: row });
        } else if (row.startsWith('+')) {
            additions += 1;
            lines.push({ kind: 'add', text: row.slice(1) });
        } else if (row.startsWith('-')) {
            deletions += 1;
            lines.push({ kind: 'del', text: row.slice(1) });
        } else if (row.startsWith('\\')) {
            lines.push({ kind: 'meta', text: row });
        } else {
            lines.push({ kind: 'ctx', text: row.startsWith(' ') ? row.slice(1) : row });
        }
    }
    while (lines.length && lines[lines.length - 1].kind === 'ctx' && !lines[lines.length - 1].text) lines.pop();
    return { lines, files, additions, deletions };
}

export type NumberedLine = { n: number; text: string };

/**
 * A file read: lines the tool already numbered (`12: text`, when a slice was asked for) keep their numbers; plain text is
 * numbered from `start`. Null for empty text.
 */
export function parseRead(output: string, start = 1): NumberedLine[] | null {
    if (!output.trim()) return null;
    const rows = output.replace(/\r?\n$/, '').split(/\r?\n/);
    const numbered = rows.length > 1 && rows.every((row) => /^\d+: ?/.test(row) || row === '');
    // The tool appends a marker when it cut the text; it is not a line of the file.
    return rows.map((row, index) => {
        if (numbered) {
            const found = /^(\d+): ?(.*)$/.exec(row);
            return found ? { n: Number(found[1]), text: found[2] } : { n: index + start, text: row };
        }
        return { n: index + start, text: row };
    });
}

export type StatusEntry = { code: string; label: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'changed'; path: string };

/** `git status --short`: two status columns and a path. */
export function parseStatus(output: string): StatusEntry[] | null {
    const rows = output.split(/\r?\n/).filter((row) => row.trim());
    const entries: StatusEntry[] = [];
    for (const row of rows) {
        const found = /^([ MADRCU?!]{2}) (.+)$/.exec(row);
        if (!found) return null;
        const code = found[1];
        const label = code === '??' ? 'untracked' : code.includes('D') ? 'deleted' : code.includes('A') ? 'added' : code.includes('R') ? 'renamed' : code.includes('M') ? 'modified' : 'changed';
        entries.push({ code: code.trim() || code, label, path: found[2] });
    }
    return entries.length ? entries : null;
}

/** A directory listing as the tool prints it: a `path:` heading, then names, directories ending in `/`. */
export function parseListing(output: string): { path: string; dirs: string[]; files: string[]; more: number } | null {
    const rows = output.split(/\r?\n/).filter((row) => row.length);
    const head = /^(.*):$/.exec(rows[0] ?? '');
    if (!head) return null;
    let more = 0;
    const dirs: string[] = [];
    const files: string[] = [];
    for (const row of rows.slice(1)) {
        const rest = /^\.\.\. (\d+) more$/.exec(row);
        if (rest) more = Number(rest[1]);
        else if (row.endsWith('/')) dirs.push(row);
        else files.push(row);
    }
    return { path: head[1], dirs, files, more };
}

/** The command's own output without the exit line and timeout marker the tool adds in front of it. */
export function shellBody(output: string): { body: string; stderr: string } {
    const clean = stripAnsi(output)
        .replace(/^\[timed out after \d+s\]\r?\n/, '')
        .replace(/^exit code -?\d+\r?\n?/, '');
    const cut = clean.indexOf('\n[stderr]\n');
    if (cut < 0) return { body: clean.replace(/\s+$/, ''), stderr: '' };
    return { body: clean.slice(0, cut).replace(/\s+$/, ''), stderr: clean.slice(cut + '\n[stderr]\n'.length).replace(/\s+$/, '') };
}

/** Extension of a path, lower-case, for a small label on a file; empty when there is none. */
export const extensionOf = (path: string): string => {
    const name = path.split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};
