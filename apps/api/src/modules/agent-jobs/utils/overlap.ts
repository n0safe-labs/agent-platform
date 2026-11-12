/**
 * Do two agents want the same files? Pure helpers over repository-relative paths.
 *
 * A path names a file or a folder: `src/payments` covers `src/payments/charge.ts`, and `src/payments/charge.ts` is covered by
 * `src/payments/`. Two paths overlap when one covers the other. There are no wildcards: a claim names real places.
 */
const norm = (path: string) => path.trim().replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');

export function covers(parent: string, child: string): boolean {
    const a = norm(parent);
    const b = norm(child);
    if (!a || !b) return false;
    return a === b || b.startsWith(`${a}/`);
}

export const pathsOverlap = (a: string, b: string): boolean => covers(a, b) || covers(b, a);

/** The pairs of paths, one from each side, that overlap (the narrower of the two is reported). */
export function overlapsBetween(left: readonly string[], right: readonly string[]): string[] {
    const found = new Set<string>();
    for (const a of left) {
        for (const b of right) {
            if (!pathsOverlap(a, b)) continue;
            found.add(norm(covers(a, b) ? b : a));
        }
    }
    return [...found].sort();
}
