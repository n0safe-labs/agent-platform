/** The fields of a source that decide whether it is time to index it again. */
export interface DueInput {
    kind: string;
    enabled: boolean;
    live: boolean;
    status: string;
    intervalHours: number;
    lastSyncAt: Date | null;
    updatedAt: Date;
}

const HOUR = 3_600_000;

/**
 * Whether the scheduler should sync this source now: never for hand-written, live, disabled, hand-only (interval 0) or
 * already-syncing sources. A source that failed waits a full interval from the failure before the next try, so a broken
 * site is not hit every five minutes.
 */
export function isDue(source: DueInput, now: number): boolean {
    if (source.intervalHours <= 0 || !source.enabled || source.live || source.kind === 'text' || source.status === 'syncing') return false;
    const last = source.lastSyncAt?.getTime() ?? null;
    const failed = source.status === 'error' ? source.updatedAt.getTime() : null;
    const reference = last === null ? failed : failed === null ? last : Math.max(last, failed);
    if (reference === null) return true;
    return now - reference >= source.intervalHours * HOUR;
}
