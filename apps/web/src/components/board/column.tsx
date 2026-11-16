import type { ReactNode } from 'react';
import { ChevronDownIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { wipLabel, wipLevel, type BoardColumn, type BoardDensity, type WipLevel } from '@/lib/board';
import type { Tone } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The column accent, carried by the header and the cell edge so a glance finds the right lane. */
const ACCENT: Record<Tone, string> = {
    ok: 'border-t-success',
    err: 'border-t-destructive',
    warn: 'border-t-warning',
    info: 'border-t-info',
    accent: 'border-t-primary',
    plain: 'border-t-border',
};

const WIP_TONE: Record<WipLevel, string> = {
    ok: 'border-transparent bg-muted text-muted-foreground',
    near: 'border-transparent bg-warning/15 text-warning',
    over: 'border-transparent bg-destructive/15 text-destructive',
};

/** Fixed widths keep columns aligned between lanes; compact trims the card padding, not the reading width. */
const width = (density: BoardDensity, collapsed: boolean): string =>
    collapsed ? 'w-12' : density === 'compact' ? 'w-[16.25rem]' : 'w-[20rem]';

export function BoardColumnHeader({ column, count, limit, density, collapsed, onToggle }: {
    column: BoardColumn;
    count: number;
    limit: number | null;
    density: BoardDensity;
    collapsed: boolean;
    onToggle: () => void;
}) {
    const level = wipLevel(count, limit);
    const ceiling = wipLabel(count, limit);
    return (
        <div className={cn('flex shrink-0 snap-start items-center gap-1.5 rounded-t-lg border border-b-0 border-t-4 bg-background/95 px-2 py-1.5 shadow-xs backdrop-blur', ACCENT[column.tone], width(density, collapsed))}>
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={!collapsed}
                aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${column.label}`}
                title={`${collapsed ? 'Expand' : 'Collapse'} ${column.label}`}
                className="flex min-w-0 items-center gap-1.5 rounded text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <ChevronDownIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', collapsed && '-rotate-90')} aria-hidden="true" />
                {collapsed ? null : <span className="truncate text-sm font-semibold">{column.label}</span>}
            </button>
            <Badge variant="secondary" className="ml-auto shrink-0 tabular-nums" aria-label={`${count} jobs`}>{count}</Badge>
            {ceiling ? (
                <Badge variant="outline" className={cn('shrink-0 gap-1 font-medium tabular-nums', WIP_TONE[level])} title={level === 'over' ? `Over the WIP limit of ${limit}` : `WIP limit ${limit}`}>
                    {level === 'over' ? <TriangleAlertIcon aria-hidden="true" /> : null}
                    {ceiling}
                </Badge>
            ) : null}
        </div>
    );
}

/** The body of one column in one swimlane. Headers live in their own sticky row, so every column lines up. */
export function BoardColumnCell({ column, density, collapsed, children }: {
    column: BoardColumn;
    density: BoardDensity;
    collapsed: boolean;
    children: ReactNode;
}) {
    return (
        <div
            aria-label={column.label}
            className={cn(
                'flex min-h-28 snap-start flex-col rounded-b-lg border border-t-0 bg-muted/20',
                ACCENT[column.tone],
                collapsed ? 'w-12 items-center px-1 py-2' : cn(width(density, false), density === 'compact' ? 'gap-1.5 p-1.5' : 'gap-2 p-2'),
            )}
        >
            {collapsed ? <span className="h-full w-px rounded bg-border" aria-hidden="true" /> : children}
        </div>
    );
}
