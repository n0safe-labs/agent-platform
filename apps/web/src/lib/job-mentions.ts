/** `!` job mentions in the composer: a pure parser and matcher over the recent jobs the API already lists. */

export interface JobMention {
    query: string;
    /** The `!…` text a pick replaces. */
    start: number;
    end: number;
}

/** What the person is typing after `!` at the caret, or null. Needs a word boundary so `wow!` stays a word. */
export function detectJobMention(text: string, caret: number): JobMention | null {
    const end = Math.max(0, Math.min(caret, text.length));
    const match = /(^|\s)!([\w.\-/]*)$/.exec(text.slice(0, end));
    if (!match) return null;
    const query = match[2] ?? '';
    return { query, start: end - query.length - 1, end };
}

/** What a picked job becomes in the message: its id, worded so the assistant can look it up. */
export function jobMentionInsert(job: { id: string }): string {
    return `job ${job.id}`;
}

export interface JobLike {
    id: string;
    title?: string | null;
    sourceRef?: string | null;
}

/** Jobs whose title, id or platform reference starts with the query first, then those that contain it; at most `max`. */
export function matchJobs<T extends JobLike>(jobs: readonly T[], query: string, max = 8): T[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return jobs.slice(0, max);
    const starts: T[] = [];
    const contains: T[] = [];
    for (const job of jobs) {
        const fields = [job.title ?? '', job.id, job.sourceRef ?? ''].map((value) => value.toLowerCase());
        if (fields.some((value) => value.startsWith(needle))) starts.push(job);
        else if (fields.some((value) => value.includes(needle))) contains.push(job);
    }
    return [...starts, ...contains].slice(0, max);
}
