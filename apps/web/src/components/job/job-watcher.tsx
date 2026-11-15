import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { collectWatchNotifications, onWatchChange, readWatched, watchMessage, writeWatched, type WatchedJob } from '@/lib/job-watch';

/** Shows a browser notification (or a toast when the page is visible) for watched jobs that finished or need a person. */
function announce(entry: WatchedJob): void {
    const body = watchMessage(entry.state);
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notification = new Notification(entry.title, { body, tag: `job-${entry.id}` });
        notification.onclick = () => {
            window.focus();
            window.location.href = `/jobs/${entry.id}`;
            notification.close();
        };
        return;
    }
    toast(entry.title, { description: body });
}

/**
 * The live half of "Notify me" on a job: one shared list of watched ids, compared with the jobs the dashboard already loads.
 * Mounted once; quiet when nothing is watched.
 */
export function JobWatcher() {
    const [watched, setWatched] = useState<WatchedJob[]>([]);
    useEffect(() => {
        const sync = () => setWatched(readWatched());
        sync();
        return onWatchChange(sync);
    }, []);

    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }),
        enabled: watched.length > 0,
        refetchInterval: watched.length > 0 ? 20_000 : false,
    });

    useEffect(() => {
        if (!jobs.data || !watched.length) return;
        const states = new Map(jobs.data.jobs.map((job) => [job.id, job.state] as const));
        const { notify, next } = collectWatchNotifications(watched, states);
        if (!notify.length) return;
        writeWatched(next);
        setWatched(next);
        for (const entry of notify) announce(entry);
    }, [jobs.data, watched]);

    return null;
}
