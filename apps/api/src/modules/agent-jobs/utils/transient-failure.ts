/** Transient provider/network failures that are worth retrying on the same job. */
const TRANSIENT = /\b(?:429|500|502|503|504|520|522|524|529)\b|EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|fetch failed|timed? ?out/i;
const PERMANENT = /\b(?:401|403|404)\b|unauthorized|forbidden|invalid api key|invalid model|could not find remote ref|no such file/i;

export function isTransientProviderFailure(message: string): boolean {
    return TRANSIENT.test(message) && !PERMANENT.test(message);
}

/** 20s, 40s, 80s… capped at 5 minutes; the scheduler honours nextAttemptAt. */
export function autoRetryDelayMs(attempt: number): number {
    return Math.min(300_000, 20_000 * 2 ** Math.max(0, Math.floor(attempt) - 1));
}
