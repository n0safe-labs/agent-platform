import { useEffect, useState } from 'react';
import { BellIcon, BellOffIcon } from 'lucide-react';
import { toast } from '@/components/app/kit';
import { announceWatchChange, onWatchChange, readWatched, unwatchJob, watchJob, writeWatched } from '@/lib/job-watch';
import { ActionButton, Tip } from './tip';

/**
 * "Tell me when this job finishes or needs me." The list lives in this browser; the global watcher compares it with live job
 * state. Asking for the browser's notification permission here keeps it tied to a click.
 */
export function WatchButton({ jobId, title, state }: { jobId: string; title: string; state: string }) {
    const [watched, setWatched] = useState(false);
    useEffect(() => {
        const sync = () => setWatched(readWatched().some((entry) => entry.id === jobId));
        sync();
        return onWatchChange(sync);
    }, [jobId]);

    const toggle = () => {
        const list = readWatched();
        if (watched) {
            const next = unwatchJob(list, jobId);
            writeWatched(next);
            toast.info('No longer watching this job');
        } else {
            const next = watchJob(list, { id: jobId, title, state });
            writeWatched(next);
            if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
            toast.success('Watching this job', { description: 'You will hear when it finishes or needs you.' });
        }
        announceWatchChange();
        setWatched(!watched);
    };

    return (
        <Tip label={watched ? 'Stop watching this job' : 'Tell me when this job finishes or needs me'}>
            <ActionButton
                icon={watched ? <BellOffIcon /> : <BellIcon />}
                label={watched ? 'Watching' : 'Notify me'}
                variant={watched ? 'secondary' : 'outline'}
                aria-pressed={watched}
                onClick={toggle}
            />
        </Tip>
    );
}
