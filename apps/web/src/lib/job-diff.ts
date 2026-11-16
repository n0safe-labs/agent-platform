/**
 * Client-side parsing of the bounded unified patches the API returns.
 * Pure: no fetching, no DOM — the diff viewer only colours what the server sent.
 */

export type DiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta';

export interface DiffLine {
    kind: DiffLineKind;
    text: string;
}

/** `+++`/`---` are file headers only before the first hunk; inside one they are content. */
export function diffLines(patch: string): DiffLine[] {
    const lines: DiffLine[] = [];
    let inHunk = false;
    const text = patch.endsWith('\n') ? patch.slice(0, -1) : patch;
    for (const line of text.split('\n')) {
        if (line.startsWith('diff --git ')) {
            inHunk = false;
            lines.push({ kind: 'meta', text: line });
        } else if (line.startsWith('@@')) {
            inHunk = true;
            lines.push({ kind: 'hunk', text: line });
        } else if (!inHunk || line.startsWith('\\')) {
            lines.push({ kind: 'meta', text: line });
        } else if (line.startsWith('+')) {
            lines.push({ kind: 'add', text: line });
        } else if (line.startsWith('-')) {
            lines.push({ kind: 'del', text: line });
        } else {
            lines.push({ kind: 'context', text: line });
        }
    }
    return lines;
}

export function diffCounts(lines: DiffLine[]): { additions: number; deletions: number } {
    return lines.reduce(
        (sum, line) => ({
            additions: sum.additions + (line.kind === 'add' ? 1 : 0),
            deletions: sum.deletions + (line.kind === 'del' ? 1 : 0),
        }),
        { additions: 0, deletions: 0 },
    );
}

/** Prev/next within one list, without wrapping at the ends. */
export function stepPath(paths: string[], current: string, delta: -1 | 1): string | null {
    const index = paths.indexOf(current);
    if (index < 0) return null;
    return paths[index + delta] ?? null;
}
