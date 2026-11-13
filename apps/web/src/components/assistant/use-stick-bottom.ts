import { useCallback, useEffect, useRef, useState } from 'react';

const NEAR = 96;

/**
 * Keeps a scroller pinned to its end while content grows, unless the person scrolled up. `jump` returns to the end.
 * Content growth is observed, so a card finishing its load does not leave the view behind.
 */
export function useStickToBottom<S extends HTMLElement, C extends HTMLElement>(changeKey: unknown) {
    const scroller = useRef<S>(null);
    const content = useRef<C>(null);
    const stuck = useRef(true);
    const [away, setAway] = useState(false);

    const toEnd = useCallback((smooth: boolean) => {
        const node = scroller.current;
        if (!node) return;
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        node.scrollTo({ top: node.scrollHeight, behavior: smooth && !reduce ? 'smooth' : 'auto' });
    }, []);

    const onScroll = useCallback(() => {
        const node = scroller.current;
        if (!node) return;
        const near = node.scrollHeight - node.scrollTop - node.clientHeight < NEAR;
        stuck.current = near;
        setAway(!near);
    }, []);

    useEffect(() => {
        if (stuck.current) toEnd(true);
    }, [changeKey, toEnd]);

    useEffect(() => {
        const node = content.current;
        if (!node || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            if (stuck.current) toEnd(false);
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, [toEnd]);

    const jump = useCallback(() => {
        stuck.current = true;
        setAway(false);
        toEnd(true);
    }, [toEnd]);

    return { scroller, content, onScroll, away, jump };
}
