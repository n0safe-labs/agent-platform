import type { ReactNode } from 'react';

/** A titled group of fields inside a form tab. */
export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
    return (
        <section className="grid gap-3">
            <div>
                <h3 className="text-sm font-semibold">{title}</h3>
                {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
            </div>
            {children}
        </section>
    );
}
