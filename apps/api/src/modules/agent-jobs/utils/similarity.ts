/**
 * Lexical issue similarity. Used to surface related issues / duplicate
 * candidates when a job is created. Deterministic and dependency-free.
 *
 * ponytail: token-overlap (Jaccard), not embeddings. Ceiling: misses semantic
 * duplicates with different wording. Upgrade path: replace `score` with an
 * embedding cosine similarity behind the same `findSimilarIssues` signature.
 */

export interface IssueLike {
    number: number;
    title: string;
    body?: string | null;
    repositoryFullName?: string;
    state?: string;
}

const STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'are', 'was', 'were',
    'not', 'but', 'you', 'your', 'when', 'what', 'how', 'why', 'can', 'should', 'would', 'could',
    'into', 'out', 'about', 'after', 'before', 'over', 'under', 'then', 'than', 'them', 'they',
]);

export function tokenize(text: string | null | undefined): string[] {
    if (!text) return [];
    return text
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((token) => token.length >= 3 && !STOPWORDS.has(token));
}

/** Jaccard similarity of the two token sets, in [0, 1]. */
export function jaccard(a: readonly string[], b: readonly string[]): number {
    const setA = new Set(a);
    const setB = new Set(b);
    if (setA.size === 0 || setB.size === 0) return 0;
    let intersection = 0;
    for (const token of setA) {
        if (setB.has(token)) intersection += 1;
    }
    const union = setA.size + setB.size - intersection;
    return union === 0 ? 0 : intersection / union;
}

export function similarity(target: IssueLike, candidate: IssueLike): number {
    const titleScore = jaccard(tokenize(target.title), tokenize(candidate.title));
    const bodyScore = jaccard(tokenize(target.body), tokenize(candidate.body));
    // Title carries more signal than the body.
    return titleScore * 0.7 + bodyScore * 0.3;
}

export function findSimilarIssues(
    target: IssueLike,
    candidates: readonly IssueLike[],
    threshold = 0.15,
    limit = 10,
): Array<IssueLike & { score: number }> {
    return candidates
        .filter((candidate) => candidate.number !== target.number || candidate.repositoryFullName !== target.repositoryFullName)
        .map((candidate) => ({ ...candidate, score: similarity(target, candidate) }))
        .filter((candidate) => candidate.score >= threshold)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}
