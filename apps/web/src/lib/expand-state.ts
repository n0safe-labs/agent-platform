import { useState } from 'react';

/**
 * Transcript rows are windowed: a row that scrolls out is unmounted. Tool detail state must survive that unmount,
 * otherwise every expansion closes itself when it leaves the viewport. Browser session storage keeps it per call id.
 */
const PREFIX = 'transcript-open:';

const read = (key: string): boolean | null => {
    if (typeof window === 'undefined') return null;
    try {
        const value = window.sessionStorage.getItem(`${PREFIX}${key}`);
        return value === '1' ? true : value === '0' ? false : null;
    } catch {
        return null;
    }
};

const write = (key: string, value: boolean): void => {
    if (typeof window === 'undefined') return;
    try {
        window.sessionStorage.setItem(`${PREFIX}${key}`, value ? '1' : '0');
    } catch {
        // private mode or a full store: expansion still works for this mount
    }
};

export function useStoredOpen(key: string | undefined, initial: boolean): [boolean, (value: boolean) => void] {
    const [open, setOpenState] = useState(() => (key ? (read(key) ?? initial) : initial));
    const setOpen = (value: boolean) => {
        if (key) write(key, value);
        setOpenState(value);
    };
    return [open, setOpen];
}

export function usePersistentOpen(key: string, initial: boolean): [boolean, (value: boolean) => void] {
    return useStoredOpen(key, initial);
}

const readNumber = (key: string): number | null => {
    if (typeof window === 'undefined') return null;
    try {
        const value = Number(window.sessionStorage.getItem(`${PREFIX}${key}`));
        return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
        return null;
    }
};

/** A bounded counter that survives an unmounted windowed row (the group's “show more”). */
export function usePersistentCount(key: string, initial: number): [number, (value: number) => void] {
    const [count, setCountState] = useState(() => readNumber(key) ?? initial);
    const setCount = (value: number) => {
        if (typeof window !== 'undefined') {
            try {
                window.sessionStorage.setItem(`${PREFIX}${key}`, String(value));
            } catch {
                // ignore
            }
        }
        setCountState(value);
    };
    return [count, setCount];
}
