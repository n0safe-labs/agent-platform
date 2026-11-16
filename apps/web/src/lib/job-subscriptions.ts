/**
 * Job subscriptions: follow a run and be told when it fails or finishes. Stored in this browser, one entry per job,
 * with the triggers the person chose. The pure rules say what a state change is worth a notification.
 */

import { TERMINAL_STATES } from './format';

export type SubscriptionTrigger = 'failure' | 'finish';

export type JobSubscription = {
    jobId: string;
    title: string;
    triggers: SubscriptionTrigger[];
    /** The state last seen, so the first change is the one that notifies. */
    lastState: string;
    createdAt: string;
    updatedAt: string;
};

export type SubscriptionStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const SUBSCRIPTIONS_KEY = 'ap-job-subscriptions';
export const SUBSCRIPTION_EVENT = 'ap-job-subscriptions-changed';
const MAX = 100;
const FAILED = new Set(['FAILED', 'TIMED_OUT']);

const defaultStorage = (): SubscriptionStorage | null => {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
};

const triggers = (value: unknown): SubscriptionTrigger[] => {
    if (!Array.isArray(value)) return ['failure', 'finish'];
    const chosen = new Set(value.filter((entry): entry is SubscriptionTrigger => entry === 'failure' || entry === 'finish'));
    return chosen.size ? [...chosen] : ['failure', 'finish'];
};

function normalize(value: unknown): JobSubscription | null {
    if (!value || typeof value !== 'object') return null;
    const entry = value as Record<string, unknown>;
    const jobId = typeof entry.jobId === 'string' ? entry.jobId.slice(0, 100) : '';
    if (!jobId) return null;
    const at = typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt)) ? entry.createdAt : new Date(0).toISOString();
    return {
        jobId,
        title: typeof entry.title === 'string' ? entry.title.slice(0, 200) : jobId,
        triggers: triggers(entry.triggers),
        lastState: typeof entry.lastState === 'string' ? entry.lastState.slice(0, 40) : '',
        createdAt: at,
        updatedAt: typeof entry.updatedAt === 'string' && Number.isFinite(Date.parse(entry.updatedAt)) ? entry.updatedAt : at,
    };
}

export function readSubscriptions(storage: SubscriptionStorage | null = defaultStorage()): JobSubscription[] {
    if (!storage) return [];
    try {
        const parsed: unknown = JSON.parse(storage.getItem(SUBSCRIPTIONS_KEY) ?? '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.map(normalize).filter((entry): entry is JobSubscription => entry !== null).slice(0, MAX);
    } catch {
        return [];
    }
}

export function writeSubscriptions(list: readonly JobSubscription[], storage: SubscriptionStorage | null = defaultStorage()): JobSubscription[] {
    const next = list.slice(0, MAX);
    try {
        storage?.setItem(SUBSCRIPTIONS_KEY, JSON.stringify(next));
    } catch {
        // The subscription stays on screen; only remembering it failed.
    }
    return next;
}

export const subscriptionFor = (list: readonly JobSubscription[], jobId: string): JobSubscription | null => list.find((entry) => entry.jobId === jobId) ?? null;

/** Following is idempotent; following again updates the title and snapshot without losing the chosen triggers. */
export function subscribe(list: readonly JobSubscription[], input: { jobId: string; title: string; state: string; triggers?: SubscriptionTrigger[] }, now = new Date().toISOString()): JobSubscription[] {
    const existing = subscriptionFor(list, input.jobId);
    const entry: JobSubscription = {
        jobId: input.jobId,
        title: input.title.slice(0, 200),
        triggers: triggers(input.triggers ?? existing?.triggers),
        lastState: input.state.slice(0, 40),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    };
    return [entry, ...list.filter((saved) => saved.jobId !== input.jobId)];
}

export function unsubscribe(list: readonly JobSubscription[], jobId: string): JobSubscription[] {
    return list.filter((entry) => entry.jobId !== jobId);
}

export function toggleTrigger(list: readonly JobSubscription[], jobId: string, trigger: SubscriptionTrigger, now = new Date().toISOString()): JobSubscription[] {
    return list.map((entry) => {
        if (entry.jobId !== jobId) return entry;
        const has = entry.triggers.includes(trigger);
        const next = has ? entry.triggers.filter((value) => value !== trigger) : [...entry.triggers, trigger];
        return { ...entry, triggers: triggers(next), updatedAt: now };
    });
}

export type SubscriptionNotice = { subscription: JobSubscription; trigger: SubscriptionTrigger; state: string };

/** Failure wins over finish when both are wanted for the same transition. */
export function notifyTrigger(subscription: Pick<JobSubscription, 'triggers'>, nextState: string): SubscriptionTrigger | null {
    if (subscription.triggers.includes('failure') && FAILED.has(nextState)) return 'failure';
    if (subscription.triggers.includes('finish') && TERMINAL_STATES.includes(nextState)) return 'finish';
    return null;
}

/**
 * Compare the stored snapshots with the current states: what to tell the person, and the new snapshots. Only a real
 * change from a non-terminal state notifies, so a reload never repeats yesterday's failure.
 */
export function collectSubscriptionNotices(list: readonly JobSubscription[], states: ReadonlyMap<string, string>): { notify: SubscriptionNotice[]; next: JobSubscription[] } {
    const notify: SubscriptionNotice[] = [];
    const next = list.map((entry) => {
        const state = states.get(entry.jobId);
        if (!state || state === entry.lastState) return entry;
        const alreadyTerminal = TERMINAL_STATES.includes(entry.lastState);
        const trigger = alreadyTerminal ? null : notifyTrigger(entry, state);
        if (trigger) notify.push({ subscription: entry, trigger, state });
        return { ...entry, lastState: state };
    });
    return { notify, next };
}

/** The sentence shown in the toast or browser notification. */
export function subscriptionMessage(notice: Pick<SubscriptionNotice, 'trigger' | 'state' | 'subscription'>): string {
    const title = notice.subscription.title || notice.subscription.jobId;
    if (notice.trigger === 'failure') return `${title} failed${notice.state === 'TIMED_OUT' ? ' (timed out)' : ''}.`;
    return notice.state === 'SUCCEEDED' ? `${title} finished successfully.` : `${title} finished (${notice.state.toLowerCase().replace(/_/g, ' ')}).`;
}
