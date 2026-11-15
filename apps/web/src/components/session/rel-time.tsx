import { useSyncExternalStore } from 'react';
import { clockTime } from '@/lib/assistant';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/** One shared 20 s ticker for every timestamp on the page: it runs only while a RelTime is mounted. */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let tick = 0;
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!timer) {
        timer = setInterval(() => {
            tick += 1;
            listeners.forEach((fn) => fn());
        }, 20_000);
    }
    return () => {
        listeners.delete(listener);
        if (!listeners.size && timer) {
            clearInterval(timer);
            timer = null;
        }
    };
};
const snapshot = () => tick;

/** "3m ago", the absolute time on hover; re-renders only itself. */
export function RelTime({ iso, className }: { iso: string | null | undefined; className?: string }) {
    useSyncExternalStore(subscribe, snapshot, snapshot);
    if (!iso) return null;
    return <time dateTime={iso} title={clockTime(iso)} className={cn('tabular-nums', className)}>{relativeTime(iso)}</time>;
}
