import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';
const STORAGE_KEY = 'ap-theme';

const systemIsDark = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;

/** The explicit theme to paint. `system` has already been resolved by the caller. */
const apply = (choice: ThemeChoice) => {
    if (typeof document === 'undefined') return;
    const dark = choice === 'dark' || (choice === 'system' && systemIsDark());
    document.documentElement.classList.toggle('dark', dark);
};

const read = (): ThemeChoice => {
    if (typeof localStorage === 'undefined') return 'system';
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
};

const ThemeContext = createContext<{ choice: ThemeChoice; setChoice: (choice: ThemeChoice) => void }>({ choice: 'system', setChoice: () => undefined });
export const useTheme = () => useContext(ThemeContext);

/** System by default; the choice is kept per browser and applied before first paint by the inline script. */
export function ThemeProvider({ children }: { children: ReactNode }) {
    const [choice, setChoiceState] = useState<ThemeChoice>(read);

    useEffect(() => {
        apply(choice);
        try {
            localStorage.setItem(STORAGE_KEY, choice);
        } catch {
            // Private mode: the theme still applies for this page.
        }
        if (choice !== 'system') return;
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = () => apply('system');
        media.addEventListener('change', onChange);
        return () => media.removeEventListener('change', onChange);
    }, [choice]);

    const setChoice = useCallback((next: ThemeChoice) => {
        apply(next);
        setChoiceState(next);
    }, []);

    return <ThemeContext.Provider value={{ choice, setChoice }}>{children}</ThemeContext.Provider>;
}
