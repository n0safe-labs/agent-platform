import type { ReactNode } from 'react';

/** One titled block on the observability dashboard. */
export function Section({ id, title, description, action, children }: { id: string; title: string; description: ReactNode; action?: ReactNode; children: ReactNode }) {
    return (
        <section aria-labelledby={id} className="grid gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                    <h2 id={id} className="text-lg font-semibold tracking-tight">{title}</h2>
                    <p className="text-sm text-muted-foreground">{description}</p>
                </div>
                {action}
            </div>
            {children}
        </section>
    );
}
