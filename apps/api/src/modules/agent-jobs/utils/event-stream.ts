import type { LiveAgentJobEvent } from '../services/agent-job-events.service';

export interface JobEventSource {
    history(jobId: string, afterSeq?: number, limit?: number): Promise<LiveAgentJobEvent[]>;
    subscribe(jobId: string, listener: (event: LiveAgentJobEvent) => void): () => void;
}

/**
 * Attach a resumable job event stream.
 *
 * Guarantees, whatever the interleaving of writers and readers:
 *  - no gaps: live events are buffered from BEFORE the backlog is read;
 *  - no duplicates and strictly increasing `seq` (a cursor is enforced on every write);
 *  - the whole backlog is replayed, paging past any single-query limit.
 *
 * Returns the unsubscribe function.
 */
export async function attachJobEventStream(options: {
    source: JobEventSource;
    jobId: string;
    afterSeq: number;
    write: (event: LiveAgentJobEvent) => void;
    pageSize?: number;
}): Promise<() => void> {
    const { source, jobId, write, pageSize = 500 } = options;
    let cursor = options.afterSeq;
    let replaying = true;
    const buffered: LiveAgentJobEvent[] = [];

    const emit = (event: LiveAgentJobEvent) => {
        if (event.seq <= cursor) return;
        cursor = event.seq;
        write(event);
    };

    const unsubscribe = source.subscribe(jobId, (event) => {
        if (replaying) buffered.push(event);
        else emit(event);
    });

    try {
        for (;;) {
            const page = await source.history(jobId, cursor, pageSize);
            for (const event of page) emit(event);
            if (page.length < pageSize) break;
        }
        replaying = false;
        for (const event of buffered.sort((a, b) => a.seq - b.seq)) emit(event);
        buffered.length = 0;
    } catch (error) {
        unsubscribe();
        throw error;
    }
    return unsubscribe;
}

/** Resume cursor: explicit `afterSeq` wins, then the standard `Last-Event-ID` header. */
export function resolveCursor(afterSeq: string | undefined, lastEventId: string | string[] | undefined): number {
    const explicit = Number(afterSeq);
    if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
    const header = Array.isArray(lastEventId) ? lastEventId[0] : lastEventId;
    const fromHeader = Number(header);
    return Number.isFinite(fromHeader) && fromHeader > 0 ? Math.floor(fromHeader) : 0;
}
