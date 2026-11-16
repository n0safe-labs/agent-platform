/** Per-file statistics and patches from a bounded unified diff. Pure: the git call lives in JobDiffService. */

export interface DiffFileStat {
    path: string;
    status: 'added' | 'modified' | 'deleted' | 'renamed' | 'binary';
    additions: number;
    deletions: number;
    binary: boolean;
}

export interface DiffSummary {
    files: DiffFileStat[];
    total: number;
    additions: number;
    deletions: number;
    truncated: boolean;
}

const DIFF_HEADER = /^diff --git a\/(.+?) b\/(.+)$/;

function pathOf(chunk: string): string | null {
    const header = chunk.split('\n', 1)[0] ?? '';
    const match = DIFF_HEADER.exec(header);
    if (match?.[2]) return match[2];
    const plus = /\n\+\+\+ b\/(.+)/.exec(chunk);
    return plus?.[1] ?? null;
}

function statusOf(chunk: string, binary: boolean): DiffFileStat['status'] {
    if (binary) return 'binary';
    if (chunk.includes('\nnew file mode ')) return 'added';
    if (chunk.includes('\ndeleted file mode ')) return 'deleted';
    if (chunk.includes('\nrename from ') || chunk.includes('\nrename to ')) return 'renamed';
    return 'modified';
}

function countLines(chunk: string): { additions: number; deletions: number } {
    let additions = 0;
    let deletions = 0;
    for (const line of chunk.split('\n')) {
        if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
        else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
    }
    return { additions, deletions };
}

/** The chunks of a unified diff, in order. */
export function diffChunks(patch: string): string[] {
    return patch
        .split(/^(?=diff --git )/m)
        .filter((chunk) => chunk.startsWith('diff --git '));
}

export function parseDiffSummary(patch: string, truncated = false, limit = 200): DiffSummary {
    const files: DiffFileStat[] = [];
    for (const chunk of diffChunks(patch)) {
        if (files.length >= Math.max(1, limit)) break;
        const path = pathOf(chunk);
        if (!path) continue;
        const binary = chunk.includes('\nBinary files ') || chunk.includes('\nGIT binary patch');
        const { additions, deletions } = binary ? { additions: 0, deletions: 0 } : countLines(chunk);
        files.push({ path, status: statusOf(chunk, binary), additions, deletions, binary });
    }
    return {
        files,
        total: files.length,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        truncated,
    };
}

/** The patch of one file, or null when the (possibly truncated) diff does not contain it. */
export function filePatch(patch: string, path: string): string | null {
    return diffChunks(patch).find((chunk) => pathOf(chunk) === path) ?? null;
}
