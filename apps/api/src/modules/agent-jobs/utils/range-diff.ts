/**
 * Pure helpers of the code-host independent diff (AgentWorkspaceService.diffBetween): which revisions may be put on a git
 * command line, how they are fetched, how the log is read, how output is bounded.
 */

/** Largest patch returned, in characters. */
export const MAX_DIFF_CHARS = 180_000;
/** Commits listed at most. */
export const MAX_RANGE_COMMITS = 100;

const REVISION = /^(?!-)[A-Za-z0-9][A-Za-z0-9._/@+-]{0,199}$/;
const SHA = /^[0-9a-f]{7,64}$/i;

/** A branch, tag or commit that cannot be read as an option or a revision operator (no `..`, `~`, `^`, `:`, spaces). */
export function safeRevision(value: string): boolean {
    return REVISION.test(value) && !value.includes('..') && !value.includes('@{') && !value.endsWith('.lock') && !value.endsWith('/');
}

export function isSha(value: string): boolean {
    return SHA.test(value);
}

/** Refspecs that fetch each revision into its own local name (`refs/review/<n>`), so several can be resolved afterwards. */
export function refspecs(revisions: readonly string[]): string[] {
    return revisions.map((revision, index) => `+${revision}:refs/review/${index}`);
}

/** Cut text at `max` characters (not in the middle of a line when a line break is near) and say whether anything was cut. */
export function boundText(text: string, max = MAX_DIFF_CHARS): { text: string; truncated: boolean } {
    if (text.length <= max) return { text, truncated: false };
    const cut = text.slice(0, max);
    const lastBreak = cut.lastIndexOf('\n');
    return { text: lastBreak > max * 0.9 ? cut.slice(0, lastBreak) : cut, truncated: true };
}

/** Field and record separators of the `git log` format below. */
export const LOG_FORMAT = '%H%x1f%an%x1f%s%x1e';

/** The output of `git log --format=LOG_FORMAT` as commits, newest first as git printed them. */
export function parseCommitLog(raw: string): Array<{ sha: string; message: string; author: string }> {
    const out: Array<{ sha: string; message: string; author: string }> = [];
    for (const record of raw.split('\x1e')) {
        const [sha, author, message] = record.trim().split('\x1f');
        if (sha && /^[0-9a-f]{40,64}$/i.test(sha)) out.push({ sha, author: author ?? '', message: (message ?? '').slice(0, 300) });
        if (out.length >= MAX_RANGE_COMMITS) break;
    }
    return out;
}

/** Add one commit's patch to what is already collected, within the budget; says when the budget ran out. */
export function appendBounded(collected: { patch: string; truncated: boolean }, piece: string, max = MAX_DIFF_CHARS): { patch: string; truncated: boolean } {
    if (collected.truncated) return collected;
    const joined = collected.patch ? `${collected.patch}\n${piece}` : piece;
    const bounded = boundText(joined, max);
    return { patch: bounded.text, truncated: bounded.truncated };
}
