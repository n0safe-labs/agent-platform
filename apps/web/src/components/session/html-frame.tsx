import { useEffect, useMemo, useRef } from 'react';
import type { AnswerValue } from '@agent-platform/api-contracts';
import { cn } from '@/lib/utils';

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`;
const BASE = '<style>:root{color-scheme:light dark}html,body{background:transparent}body{font:14px system-ui,sans-serif;margin:8px}</style>';
const MAX_ANSWER = 4000;

/** What a widget may post: `{ answer }` with a JSON value small enough for the API. */
export function readWidgetAnswer(data: unknown): AnswerValue | undefined {
    if (!data || typeof data !== 'object' || !('answer' in data)) return undefined;
    const answer = (data as { answer: unknown }).answer;
    try {
        const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
        if (answer === undefined || text.length > MAX_ANSWER) return undefined;
    } catch {
        return undefined;
    }
    return answer as AnswerValue;
}

/**
 * Agent-written HTML in a sandbox (scripts only: an opaque origin, no navigation, no popups, no network via CSP).
 * The CSP and styles are a convenience layer; the sandbox attribute is the security boundary.
 */
export function HtmlFrame({ html, title, onAnswer, className }: { html: string; title: string; onAnswer?: (answer: AnswerValue) => void; className?: string }) {
    const frame = useRef<HTMLIFrameElement>(null);
    const srcDoc = useMemo(() => `<!doctype html><html><head><meta charset="utf-8">${CSP}${BASE}</head><body>${html}</body></html>`, [html]);

    useEffect(() => {
        if (!onAnswer) return;
        const listener = (event: MessageEvent) => {
            // The sandbox origin is opaque ("null"): the only trustworthy check is the sending window.
            if (event.source !== frame.current?.contentWindow) return;
            const answer = readWidgetAnswer(event.data);
            if (answer !== undefined) onAnswer(answer);
        };
        window.addEventListener('message', listener);
        return () => window.removeEventListener('message', listener);
    }, [onAnswer]);

    return (
        <iframe
            ref={frame}
            title={title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            loading="lazy"
            srcDoc={srcDoc}
            className={cn('block h-56 min-h-32 w-full resize-y overflow-auto rounded-md border bg-transparent', className)}
        />
    );
}
