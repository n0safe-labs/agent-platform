import type { ReactNode } from 'react';
import { CircleCheckIcon, CircleMinusIcon, CircleXIcon, ExternalLinkIcon, Loader2Icon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { checksMeta } from './git-view-models';
import { initial, isWebUrl } from './view-models';

const DOT = { ok: 'bg-success', err: 'bg-destructive', warn: 'bg-warning', info: 'bg-info', plain: 'bg-muted-foreground/50' } as const;

/** A person as a tinted tile with their initial (no avatar pictures come with the cards). */
export function PersonMark({ name, className }: { name: string; className?: string }) {
    return (
        <span className={cn('grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary', className)} title={name} aria-hidden="true">
            {initial(name)}
        </span>
    );
}

/** Checks of a pull request as a dot with its meaning in the tooltip and for screen readers; nothing when unknown. */
export function ChecksDot({ state }: { state: string | null | undefined }) {
    const meta = checksMeta(state);
    if (!meta) return null;
    return <span className={cn('size-2 shrink-0 rounded-full', DOT[meta.tone], meta.kind === 'pending' && 'animate-pulse motion-reduce:animate-none')} role="img" aria-label={meta.label} title={meta.label} />;
}

/** An icon button-sized link that opens a web address in a new tab; nothing for an address that is not http(s). */
export function OutLink({ url, label, children }: { url: string | null | undefined; label: string; children?: ReactNode }) {
    if (!url || !isWebUrl(url)) return null;
    return (
        <a href={url} target="_blank" rel="noreferrer noopener" aria-label={label} title={label} className="inline-flex shrink-0 items-center gap-1 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            {children ?? <ExternalLinkIcon className="size-3.5" aria-hidden="true" />}
        </a>
    );
}

/** The icon of one check. */
export function CheckStatusIcon({ status }: { status: string }) {
    if (status === 'success') return <CircleCheckIcon className="size-4 text-success" aria-label="Passed" />;
    if (status === 'failure') return <CircleXIcon className="size-4 text-destructive" aria-label="Failed" />;
    if (status === 'pending') return <Loader2Icon className="size-4 animate-spin text-warning motion-reduce:animate-none" aria-label="Running" />;
    return <CircleMinusIcon className="size-4 text-muted-foreground" aria-label="Skipped" />;
}
