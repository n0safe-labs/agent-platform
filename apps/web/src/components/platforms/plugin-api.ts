import type { Tone } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';

/** A JSON call to the dashboard API failed; `message` is the server's own sentence when it has one. */
export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
        this.name = 'ApiError';
    }
}

/** One JSON call, with the session cookie, to any dashboard route. */
export async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`, {
        credentials: 'include',
        ...init,
        headers: {
            ...(init.body ? { 'content-type': 'application/json' } : {}),
            ...(init.headers as Record<string, string> | undefined),
        },
    });
    const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!response.ok) throw new ApiError(body?.message ?? `The request answered ${response.status}`, response.status);
    if (body === null) throw new ApiError('The server answered with no JSON', response.status);
    return body;
}

/** One call to a platform plugin's own routes (`/plugins/<id>/<path>`). */
export const pluginJson = <T,>(pluginId: string, path: string, init?: RequestInit): Promise<T> =>
    apiJson<T>(`/plugins/${pluginId}/${path.replace(/^\/+/, '')}`, init);

/** A platform status (pipeline, job, step) as a badge tone. */
export function statusTone(status: string | null | undefined): Tone {
    const value = (status ?? '').toLowerCase();
    if (['success', 'succeeded', 'successful', 'passed', 'completed', 'done', 'closed'].includes(value)) return 'ok';
    if (['failed', 'failure', 'error', 'timedout', 'timed_out', 'blocked'].includes(value)) return 'err';
    if (['running', 'in_progress', 'pending', 'queued', 'created', 'paused'].includes(value)) return 'warn';
    if (['skipped', 'canceled', 'cancelled', 'manual'].includes(value)) return 'plain';
    return 'info';
}

/** Seconds as `1m 4s`; null when the platform did not measure it. */
export function formatDuration(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined) return '—';
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
