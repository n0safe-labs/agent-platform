import { useEffect, useRef, useState } from 'react';
import { RefreshCwIcon, WifiIcon, WifiOffIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { useNow } from '@/components/session/use-job-session';
import { apiBaseUrl } from '@/lib/api';

export type StreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'stale' | 'offline' | 'complete';

/**
 * Watch the job's SSE stream itself, not just the data: the event source reports when it opens and when it drops, and
 * the age of the last frame catches a connection that stays open while nothing arrives. A second connection is opened
 * only to report health; the session keeps using the stream it already has.
 */
export function useJobStreamMonitor(jobId: string, live: boolean): { status: StreamStatus; lastEventAt: number | null } {
    const [status, setStatus] = useState<StreamStatus>('connecting');
    const [lastEventAt, setLastEventAt] = useState<number | null>(null);
    const lastRef = useRef<number | null>(null);

    useEffect(() => {
        if (typeof window === 'undefined' || !jobId || !live) {
            setStatus('complete');
            return;
        }
        let closed = false;
        let source: EventSource | null = null;
        const url = new URL(`${apiBaseUrl}/agent-jobs/events/stream?jobId=${encodeURIComponent(jobId)}`);
        try {
            source = new EventSource(url.toString(), { withCredentials: true });
        } catch {
            setStatus('offline');
            return;
        }
        setStatus('connecting');
        source.onopen = () => {
            if (closed) return;
            lastRef.current = Date.now();
            setLastEventAt(lastRef.current);
            setStatus('connected');
        };
        source.addEventListener('job-event', () => {
            if (closed) return;
            lastRef.current = Date.now();
            setLastEventAt(lastRef.current);
            setStatus('connected');
        });
        source.onerror = () => {
            if (closed) return;
            setStatus(navigator.onLine ? 'reconnecting' : 'offline');
        };
        const goOnline = () => setStatus((current) => (current === 'offline' ? 'reconnecting' : current));
        const goOffline = () => setStatus('offline');
        window.addEventListener('online', goOnline);
        window.addEventListener('offline', goOffline);
        const timer = window.setInterval(() => {
            if (closed || !lastRef.current) return;
            if (Date.now() - lastRef.current > 120_000) setStatus((current) => (current === 'connected' ? 'stale' : current));
        }, 5_000);
        return () => {
            closed = true;
            window.clearInterval(timer);
            window.removeEventListener('online', goOnline);
            window.removeEventListener('offline', goOffline);
            source?.close();
        };
    }, [jobId, live]);

    return { status, lastEventAt };
}

const TONE: Record<StreamStatus, 'ok' | 'warn' | 'err' | 'plain'> = { connected: 'ok', connecting: 'warn', reconnecting: 'warn', stale: 'err', offline: 'err', complete: 'plain' };

/**
 * The header's live-connection chip: connected, reconnecting, stale or finished, how long ago the last event arrived,
 * and a manual refresh for when someone does not trust the stream.
 */
export function LiveConnection({ jobId, live, onRefresh }: { jobId: string; live: boolean; onRefresh: () => Promise<unknown> | void }) {
    const { status, lastEventAt } = useJobStreamMonitor(jobId, live);
    const now = useNow(live);
    const [refreshing, setRefreshing] = useState(false);
    const age = lastEventAt ? Math.max(0, Math.round((now - lastEventAt) / 1000)) : null;
    const label = status === 'connected' ? 'Live' : status === 'connecting' ? 'Connecting' : status === 'reconnecting' ? 'Reconnecting' : status === 'stale' ? 'Stream stale' : status === 'offline' ? 'Offline' : 'Finished';
    const Icon = status === 'offline' ? WifiOffIcon : WifiIcon;

    const refresh = async () => {
        setRefreshing(true);
        try {
            await onRefresh();
        } finally {
            setRefreshing(false);
        }
    };

    return (
        <span className="inline-flex items-center gap-1.5" title={age !== null ? `Last event ${age}s ago` : 'No event received yet'}>
            <StatusBadge tone={TONE[status]} pulse={status === 'connecting' || status === 'reconnecting'}>
                <Icon className="size-3" aria-hidden="true" />{label}
            </StatusBadge>
            <span className="text-[11px] text-muted-foreground tabular-nums">{age === null ? 'no events yet' : `event ${age}s ago`}</span>
            <Button size="xs" variant="ghost" disabled={refreshing} onClick={() => void refresh()} title="Fetch the job, its events and its sub-agents again">
                <RefreshCwIcon className={refreshing ? 'animate-spin' : undefined} />Refresh
            </Button>
        </span>
    );
}
