import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** The common surface of every tool card: same border, radius and header so cards read as one family. */
export function CardFrame({ icon, title, meta, children, className, accent }: { icon: ReactNode; title: ReactNode; meta?: ReactNode; children?: ReactNode; className?: string; accent?: string }) {
    return (
        <section className={cn('overflow-hidden rounded-xl border bg-card text-sm shadow-xs', accent, className)}>
            <header className="flex items-center gap-2 px-3.5 py-2.5">
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5">{icon}</span>
                <h4 className="min-w-0 flex-1 truncate text-[13px] font-medium">{title}</h4>
                {meta ? <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">{meta}</div> : null}
            </header>
            {children ? <div className="border-t">{children}</div> : null}
        </section>
    );
}

export function Chip({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
    return (
        <span title={title} className={cn('inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0', className)}>
            {children}
        </span>
    );
}
