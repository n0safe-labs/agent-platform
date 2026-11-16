import { useEffect, useRef } from 'react';

export type ShortcutHandlers = { follow: () => void; search: () => void; error: (dir: 1 | -1) => void; ask: () => void; help: () => void; approve: () => void; deny: () => void; step: (dir: 1 | -1) => void };

/** What each key does, for the shortcuts popover. */
export const SHORTCUTS: Array<{ keys: string; what: string }> = [
    { keys: 'f', what: 'Follow live on or off' },
    { keys: '/', what: 'Search this session' },
    { keys: 'j', what: 'Next error' },
    { keys: 'k', what: 'Previous error' },
    { keys: 'a', what: 'Ask the assistant about this job' },
    { keys: 'e', what: 'Explain a failed job' },
    { keys: 'h', what: 'Hand a failure or investigation to a fixer' },
    { keys: 'y', what: 'Approve the first pending request (Inbox)' },
    { keys: 'n', what: 'Deny the first pending request (Inbox)' },
    { keys: ']', what: 'Next debugger step' },
    { keys: '[', what: 'Previous debugger step' },
    { keys: '?', what: 'Show these shortcuts' },
];

const typing = (target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    return Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest?.('[role="dialog"],[role="menu"],[role="listbox"]')));
};

/** Minimal keyboard shortcuts for the job page. Never fires while typing, in a dialog or with a modifier held. */
export function useJobShortcuts(handlers: ShortcutHandlers) {
    const ref = useRef(handlers);
    ref.current = handlers;
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
            const h = ref.current;
            if (event.key === 'f') h.follow();
            else if (event.key === '/') h.search();
            else if (event.key === 'j') h.error(1);
            else if (event.key === 'k') h.error(-1);
            else if (event.key === 'a') h.ask();
            else if (event.key === 'y') h.approve();
            else if (event.key === 'n') h.deny();
            else if (event.key === ']') h.step(1);
            else if (event.key === '[') h.step(-1);
            else if (event.key === '?') h.help();
            else return;
            event.preventDefault();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);
}

/** The two failure actions have their own keys: 'e' explains, 'h' hands off. Same guard as the page shortcuts. */
export function useActionShortcuts(handlers: { explain?: (() => void) | undefined; handoff?: (() => void) | undefined }) {
    const ref = useRef(handlers);
    ref.current = handlers;
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
            const h = ref.current;
            if (event.key === 'e' && h.explain) h.explain();
            else if (event.key === 'h' && h.handoff) h.handoff();
            else return;
            event.preventDefault();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);
}
