/** Background work (jobs the assistant started) that changed in a way the conversation should see. */

import { TERMINAL_STATES } from './format';

export interface BackgroundJobState {
    id: string;
    title: string;
    state: string;
}

export interface BackgroundEvent {
    id: string;
    jobId: string;
    title: string;
    state: string;
}

const notable = (state: string): boolean => state === 'WAITING_FOR_INPUT' || TERMINAL_STATES.includes(state);

/** New events since the previous snapshot; `previous === null` only records the baseline (opening a chat does not replay old work). */
export function collectBackgroundEvents(
    previous: ReadonlyMap<string, string> | null,
    jobs: ReadonlyArray<{ id: string; issueTitle?: string | null; sourceRef?: string; state: string }>,
): { events: BackgroundEvent[]; next: Map<string, string> } {
    const next = new Map<string, string>();
    const events: BackgroundEvent[] = [];
    for (const job of jobs) {
        next.set(job.id, job.state);
        if (!previous) continue;
        const before = previous.get(job.id);
        if (before === job.state || !notable(job.state)) continue;
        events.push({ id: `${job.id}:${job.state}`, jobId: job.id, title: job.issueTitle ?? job.sourceRef ?? 'Agent job', state: job.state });
    }
    return { events, next };
}

/** A sentence the person can send to the assistant about a background update. */
export function backgroundPrompt(event: BackgroundEvent): string {
    return `The background job “${event.title}” just changed to ${event.state.replace(/_/g, ' ').toLowerCase()}. Look at what happened and tell me whether I need to do anything.`;
}
