import { StatusBadge, type Tone } from '@/components/app/kit';
import { cn } from '@/lib/utils';

/**
 * Where a number or a statement came from. The dashboard must never present a guess as a measurement: every panel that
 * shows usage, cost, health, queue position or permissions says which of these it is.
 */
export type DataSource = 'live' | 'measured' | 'estimated' | 'unreported' | 'empty';

export const DATA_SOURCE_LABEL: Record<DataSource, string> = {
    live: 'Live',
    measured: 'Measured',
    estimated: 'Estimated',
    unreported: 'Not reported',
    empty: 'No runs yet',
};

const TONE: Record<DataSource, Tone> = {
    live: 'info',
    measured: 'ok',
    estimated: 'warn',
    unreported: 'plain',
    empty: 'plain',
};

const DETAIL: Record<DataSource, string> = {
    live: 'Read from the live event stream.',
    measured: 'Reported by the runtime or the platform.',
    estimated: 'Calculated from text, prices or history; not measured.',
    unreported: 'The source reported nothing. This is not zero.',
    empty: 'There is no data to summarize yet.',
};

/** The badge for a value's provenance, with an optional age and a sentence explaining it. */
export function DataSourceBadge({ source, at, detail, className }: { source: DataSource; at?: string | null | undefined; detail?: string | undefined; className?: string }) {
    const title = [detail ?? DETAIL[source], at ? `Updated ${at}` : null].filter(Boolean).join(' ');
    return (
        <StatusBadge tone={TONE[source]} className={cn('shrink-0 text-[10px] font-normal', className)}>
            <span title={title}>{at && source === 'live' ? `${DATA_SOURCE_LABEL[source]} · ${at}` : DATA_SOURCE_LABEL[source]}</span>
        </StatusBadge>
    );
}

/** `measured` when the host gave a number, `unreported` when it gave null. Never turns unknown into 0. */
export function countSource(value: number | null | undefined): DataSource {
    return value === null || value === undefined ? 'unreported' : 'measured';
}

/** `empty` when a collection has never produced a run, `measured` once it has. */
export function runsSource(runs: number): DataSource {
    return runs > 0 ? 'measured' : 'empty';
}

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'stale' | 'offline' | 'finished';

const CONNECTION_TONE: Record<ConnectionState, Tone> = {
    connecting: 'info',
    connected: 'ok',
    reconnecting: 'warn',
    stale: 'warn',
    offline: 'err',
    finished: 'plain',
};

const CONNECTION_LABEL: Record<ConnectionState, string> = {
    connecting: 'Connecting',
    connected: 'Live',
    reconnecting: 'Reconnecting',
    stale: 'Stale',
    offline: 'Offline',
    finished: 'Finished',
};

/** Connection to a live stream, with the age of the last event. Shared by every live surface. */
export function ConnectionBadge({ state, lastEventAt, now, className }: { state: ConnectionState; lastEventAt?: string | null | undefined; now?: number | undefined; className?: string }) {
    const age = lastEventAge(lastEventAt, now);
    return (
        <StatusBadge tone={CONNECTION_TONE[state]} pulse={state === 'connected' || state === 'connecting'} className={cn('shrink-0 text-[11px] font-normal', className)}>
            {CONNECTION_LABEL[state]}
            {age ? <span className="text-muted-foreground">· {age}</span> : null}
        </StatusBadge>
    );
}

/** “4s ago”, “2m ago”, “1h ago”; null when there has never been an event. */
export function lastEventAge(at: string | null | undefined, now = Date.now()): string | null {
    if (!at) return null;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) return null;
    const seconds = Math.max(0, Math.round((now - ms) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
}
