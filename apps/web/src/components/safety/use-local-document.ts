import { useEffect, useState } from 'react';
import { readLocalDocument, writeLocalDocument } from '@/lib/safety-console';

/**
 * A document kept in this browser. Reading happens after mount so server rendering and hydration agree;
 * once loaded, every change is written back. Storage being unavailable is not fatal (see writeLocalDocument).
 */
export function useLocalDocument<T>(key: string, fallback: T): [T, (value: T) => void, boolean] {
    const [value, setValue] = useState<T>(fallback);
    const [ready, setReady] = useState(false);
    useEffect(() => {
        setValue(readLocalDocument(key, fallback));
        setReady(true);
        // The fallback is a value, not a dependency: only a different key should reload.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    useEffect(() => {
        if (ready) writeLocalDocument(key, value);
    }, [key, value, ready]);
    return [value, setValue, ready];
}
