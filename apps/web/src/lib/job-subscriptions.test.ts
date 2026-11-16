import { describe, expect, it } from 'vitest';
import {
    collectSubscriptionNotices,
    notifyTrigger,
    readSubscriptions,
    subscribe,
    subscriptionFor,
    subscriptionMessage,
    toggleTrigger,
    unsubscribe,
    writeSubscriptions,
    type SubscriptionStorage,
} from './job-subscriptions';

const store = (): SubscriptionStorage & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

const at = '2026-01-01T10:00:00.000Z';
const follow = (list: ReturnType<typeof subscribe>, jobId: string, state = 'RUNNING') => subscribe(list, { jobId, title: jobId, state }, at);

describe('subscriptions', () => {
    it('follows once per job and keeps the chosen triggers', () => {
        let list = follow([], 'a');
        list = follow(list, 'a');
        expect(list).toHaveLength(1);
        list = toggleTrigger(list, 'a', 'finish', at);
        expect(subscriptionFor(list, 'a')?.triggers).toEqual(['failure']);
        list = toggleTrigger(list, 'a', 'finish', at);
        expect(subscriptionFor(list, 'a')?.triggers).toEqual(['failure', 'finish']);
        expect(unsubscribe(list, 'a')).toEqual([]);
    });

    it('persists and drops corrupt rows', () => {
        const storage = store();
        writeSubscriptions(follow([], 'a'), storage);
        expect(readSubscriptions(storage).map((entry) => entry.jobId)).toEqual(['a']);
        storage.setItem('ap-job-subscriptions', JSON.stringify([{ jobId: '' }, { jobId: 'b', title: 'B', lastState: 'RUNNING' }]));
        expect(readSubscriptions(storage).map((entry) => entry.jobId)).toEqual(['b']);
    });
});

describe('what notifies', () => {
    it('distinguishes a failure from any other finish', () => {
        const both = { triggers: ['failure', 'finish'] as Array<'failure' | 'finish'> };
        expect(notifyTrigger(both, 'FAILED')).toBe('failure');
        expect(notifyTrigger(both, 'TIMED_OUT')).toBe('failure');
        expect(notifyTrigger(both, 'SUCCEEDED')).toBe('finish');
        expect(notifyTrigger(both, 'CANCELLED')).toBe('finish');
        expect(notifyTrigger(both, 'RUNNING')).toBeNull();
        expect(notifyTrigger({ triggers: ['finish'] }, 'FAILED')).toBe('finish');
    });

    it('notifies once on the transition and updates the snapshot', () => {
        const list = follow([], 'a');
        const first = collectSubscriptionNotices(list, new Map([['a', 'SUCCEEDED']]));
        expect(first.notify.map((notice) => notice.trigger)).toEqual(['finish']);
        expect(first.next[0]?.lastState).toBe('SUCCEEDED');
        expect(collectSubscriptionNotices(first.next, new Map([['a', 'SUCCEEDED']])).notify).toEqual([]);
        expect(collectSubscriptionNotices(first.next, new Map([['a', 'FAILED']])).notify).toEqual([]);
    });

    it('does not repeat a terminal state stored on reload', () => {
        const list = follow([], 'a', 'FAILED');
        expect(collectSubscriptionNotices(list, new Map([['a', 'FAILED']])).notify).toEqual([]);
    });

    it('words the message with the job title', () => {
        const list = follow([], 'a');
        const notice = collectSubscriptionNotices(list, new Map([['a', 'FAILED']])).notify[0]!;
        expect(subscriptionMessage(notice)).toContain('failed');
        expect(subscriptionMessage({ ...notice, trigger: 'finish', state: 'SUCCEEDED' })).toContain('successfully');
    });
});
