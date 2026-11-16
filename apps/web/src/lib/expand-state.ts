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

export function usePersistentOpen(key: string, initial: boolean): [boolean, (value: boolean) => void] {
    const [open, setOpenState] = useState(() => read(key) ?? initial);
    const setOpen = (value: boolean) => {
        write(key, value);
        setOpenState(value);
    };
    return [open, setOpen];
}
