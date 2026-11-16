import type { ReactNode } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import type { BoardColumn, BoardDensity } from '@/lib/board';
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

export function BoardColumnHeader({ column, count, collapsed, onToggle }: {
    column: BoardColumn;
    count: number;
    collapsed: boolean;
    onToggle: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${column.label}`}
            title={`${collapsed ? 'Expand' : 'Collapse'} ${column.label}`}
            className={cn('flex w-full items-center gap-1.5 rounded-lg border border-t-4 bg-card px-2 py-1.5 text-left shadow-xs hover:bg-muted/40', ACCENT[column.tone])}
        >
            <ChevronDownIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', collapsed && '-rotate-90')} aria-hidden="true" />
            {collapsed ? null : <span className="truncate text-xs font-semibold uppercase tracking-wide">{column.label}</span>}
            <Badge variant="secondary" className="ml-auto tabular-nums">{count}</Badge>
        </button>
    );
}

/** The body of one column in one swimlane. The header lives in its own row, so every lane lines up. */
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
                'flex min-h-16 flex-col rounded-lg border border-t-4 bg-muted/20',
                ACCENT[column.tone],
                collapsed ? 'items-center px-0.5 py-1' : density === 'compact' ? 'gap-1 p-1' : 'gap-2 p-2',
            )}
        >
            {collapsed ? <span className="h-full w-px rounded bg-border" aria-hidden="true" /> : children}
        </div>
    );
}
