import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { collectWatchNotifications, onWatchChange, readWatched, watchMessage, writeWatched, type WatchedJob } from '@/lib/job-watch';
import { collectSubscriptionNotices, readSubscriptions, subscriptionMessage, SUBSCRIPTION_EVENT, writeSubscriptions, type JobSubscription } from '@/lib/job-subscriptions';

/** Shows a browser notification (or a toast when the page is visible) for a job that finished or needs a person. */
export function announceJob(title: string, body: string, jobId: string): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notification = new Notification(title, { body, tag: `job-${jobId}` });
        notification.onclick = () => {
            window.focus();
            window.location.href = `/jobs/${jobId}`;
            notification.close();
        };
        return;
    }
    toast(title, { description: body });
}

/**
 * The live half of "Notify me" and of job subscriptions: one shared list of watched ids and one of followed jobs,
 * compared with the jobs the dashboard already loads. Mounted once; quiet when neither list has anything.
 */
export function JobWatcher() {
    const [watched, setWatched] = useState<WatchedJob[]>([]);
    const [followed, setFollowed] = useState<JobSubscription[]>([]);
    useEffect(() => {
        const syncWatched = () => setWatched(readWatched());
        const syncFollowed = () => setFollowed(readSubscriptions());
        syncWatched();
        syncFollowed();
        const offWatch = onWatchChange(syncWatched);
        window.addEventListener(SUBSCRIPTION_EVENT, syncFollowed);
        return () => {
            offWatch();
            window.removeEventListener(SUBSCRIPTION_EVENT, syncFollowed);
        };
    }, []);

    const active = watched.length + followed.length;
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }),
        enabled: active > 0,
        refetchInterval: active > 0 ? 20_000 : false,
    });

    useEffect(() => {
        if (!jobs.data || !active) return;
        const states = new Map(jobs.data.jobs.map((job) => [job.id, job.state] as const));
        if (watched.length) {
            const { notify, next } = collectWatchNotifications(watched, states);
            if (notify.length) {
                writeWatched(next);
                setWatched(next);
                for (const entry of notify) announceJob(entry.title, watchMessage(entry.state), entry.id);
            }
        }
        if (followed.length) {
            const { notify, next } = collectSubscriptionNotices(followed, states);
            const watchedIds = new Set(watched.map((entry) => entry.id));
            if (next.some((entry, index) => entry.lastState !== followed[index]?.lastState)) {
                writeSubscriptions(next);
                setFollowed(next);
            }
            for (const notice of notify) {
                if (watchedIds.has(notice.subscription.jobId)) continue;
                announceJob(notice.subscription.title, subscriptionMessage(notice), notice.subscription.jobId);
            }
        }
    }, [jobs.data, watched, followed, active]);

    return null;
}
