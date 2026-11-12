import { useEffect } from 'react';
import { apiBaseUrl } from './api';

/**
 * Subscribe to a Server-Sent Events stream. Authentication is the session cookie
 * (`withCredentials`); no token is ever put in the URL.
 */
export function useEventStream(
    path: string,
    onEvent: (event: Record<string, unknown>) => void,
    deps: readonly unknown[] = [],
    eventName = 'job-event',
): void {
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const url = new URL(`${apiBaseUrl}${path}`);

        const source = new EventSource(url.toString(), { withCredentials: true });
        source.addEventListener(eventName, (event) => {
            try {
                onEvent(JSON.parse((event as MessageEvent<string>).data));
            } catch {
                // Ignore malformed frames.
            }
        });
        return () => source.close();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps as unknown[]);
}
