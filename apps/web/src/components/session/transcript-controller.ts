import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { debugSteps } from '@/lib/hitl';
import { errorIndex, searchMatches, type ViewMode } from '@/lib/job-view';
import type { Session } from '@/lib/session';
import type { ExpandSignal } from './tool-call';

/**
 * The transcript's view state, lifted out of the transcript so the header, the right rail and the keyboard can drive it:
 * which items show, the search, follow-live, and "go to this call" (from the Files tab, from j/k, from search).
 */
export function useTranscriptController(session: Pick<Session, 'items'>, live: boolean) {
    const [mode, setModeState] = useState<ViewMode>('all');
    const [query, setQueryState] = useState('');
    const [follow, setFollow] = useState(true);
    const [expand, setExpand] = useState<ExpandSignal>({ open: false, n: 0 });
    const [showAll, setShowAll] = useState(false);
    const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
    const [errorAt, setErrorAt] = useState(-1);
    const [matchAt, setMatchAt] = useState(-1);
    const searchRef = useRef<HTMLInputElement>(null);
    const clear = useRef<ReturnType<typeof setTimeout> | null>(null);

    const errors = useMemo(() => errorIndex(session.items), [session.items]);
    const matches = useMemo(() => searchMatches(session.items, query), [session.items, query]);
    const steps = useMemo(() => debugSteps(session.items), [session.items]);
    const [stepAt, setStepAt] = useState(-1);

    useEffect(() => () => { if (clear.current) clearTimeout(clear.current); }, []);
    useEffect(() => { if (!live) setFollow(false); else setFollow(true); }, [live]);

    /** Scroll to a DOM id of the transcript: shows everything, opens its group, flashes it for a moment. */
    const jumpTo = useCallback((id: string) => {
        setModeState('all');
        setShowAll(true);
        setFollow(false);
        setFocus((value) => ({ id, n: (value?.n ?? 0) + 1 }));
        if (clear.current) clearTimeout(clear.current);
        clear.current = setTimeout(() => setFocus(null), 2600);
    }, []);

    const step = useCallback((list: string[], at: number, dir: 1 | -1, setAt: (n: number) => void) => {
        if (!list.length) return;
        const next = at < 0 ? (dir === 1 ? 0 : list.length - 1) : (at + dir + list.length) % list.length;
        setAt(next);
        jumpTo(list[next]);
    }, [jumpTo]);

    const errorIds = useMemo(() => errors.map((entry) => entry.domId), [errors]);
    const stepIds = useMemo(() => steps.map((entry) => entry.domId), [steps]);
    const goToStep = useCallback((index: number) => {
        if (!steps.length) return;
        const next = (index + steps.length) % steps.length;
        setStepAt(next);
        jumpTo(steps[next]!.domId);
    }, [jumpTo, steps]);
    return {
        mode,
        setMode: (value: ViewMode) => { setModeState(value); setErrorAt(-1); },
        query,
        setQuery: (value: string) => { setQueryState(value); setMatchAt(-1); },
        follow,
        setFollow,
        expand,
        expandAll: (open: boolean) => setExpand((value) => ({ open, n: value.n + 1 })),
        showAll,
        focus,
        jumpTo,
        errors,
        errorAt,
        nextError: (dir: 1 | -1 = 1) => step(errorIds, errorAt, dir, setErrorAt),
        matches,
        matchAt,
        nextMatch: (dir: 1 | -1 = 1) => step(matches, matchAt, dir, setMatchAt),
        debugSteps: steps,
        stepAt,
        nextStep: (dir: 1 | -1 = 1) => step(stepIds, stepAt, dir, setStepAt),
        nextStepTo: goToStep,
        focusSearch: () => { searchRef.current?.focus(); searchRef.current?.select(); },
        searchRef,
    };
}

export type TranscriptController = ReturnType<typeof useTranscriptController>;
