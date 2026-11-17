import { useMemo } from 'react';
import { GaugeIcon } from 'lucide-react';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

type Section = { name: string; tokens: number; pct: number };
export type ContextBudget = {
    total: number;
    budgetTokens: number;
    pctOfBudget: number;
    largest: string | null;
    sections: Section[];
    pruning: { stubs: number; stubReclaimTokens: number; summaryReclaimTokens: number; reclaimableTokens: number; projectedTokens: number; overBudgetAfter: boolean };
};

const FENCE = /```agent-budget\s*\n([\s\S]*?)```/;

/** The latest accounting the native compactor emitted, or null. */
export function contextBudgetOf(session: Pick<Session, 'items'>): ContextBudget | null {
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== 'context-budget' || typeof item.card.body !== 'string') continue;
        const match = FENCE.exec(item.card.body);
        if (!match) continue;
        try {
            const parsed = JSON.parse(match[1]) as ContextBudget;
            if (Array.isArray(parsed.sections) && typeof parsed.total === 'number') return parsed;
        } catch {
            // The previous valid accounting stays visible.
        }
    }
    return null;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const tokens = (value: number) => (value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : String(value));

/** Where the context budget went, section by section, and what the next compaction would reclaim. */
export function AgentContextBudget({ session }: { session: Session }) {
    const budget = useMemo(() => contextBudgetOf(session), [session]);
    if (!budget) return <EmptyState icon={<GaugeIcon />} title="No context accounting yet">Once the run gets close to its context budget, the sections and the pruning preview show up here.</EmptyState>;
    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <h3 className="flex flex-wrap items-center gap-1.5 font-medium">
                    {tokens(budget.total)} / {budget.budgetTokens ? tokens(budget.budgetTokens) : '—'} tokens
                    <DataSourceBadge source="measured" detail="Accounted by the native compactor." />
                </h3>
                <span className={cn('text-xs', budget.pctOfBudget >= 0.9 ? 'text-warning' : 'text-muted-foreground')}>{percent(budget.pctOfBudget)} of budget</span>
            </div>
            <dl className="grid gap-1.5" aria-label="Context sections">
                {budget.sections.map((section) => (
                    <div key={section.name} className="grid min-w-0 grid-cols-[4rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-xs sm:grid-cols-[5rem_1fr_4rem]">
                        <dt className={cn('truncate capitalize', budget.largest === section.name && 'font-medium')} title={section.name}>{section.name}</dt>
                        <dd className="h-2 overflow-hidden rounded-full bg-muted" aria-label={`${section.name}: ${percent(section.pct)}`}>
                            <div className={cn('h-full rounded-full', budget.largest === section.name ? 'bg-primary' : 'bg-muted-foreground/40')} style={{ width: `${Math.max(1, Math.round(section.pct * 100))}%` }} />
                        </dd>
                        <dd className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{tokens(section.tokens)} · {percent(section.pct)}</dd>
                    </div>
                ))}
            </dl>
            <div className="grid gap-1 rounded-md border bg-muted/30 p-2 text-xs text-muted-foreground">
                <p>Pruning preview: {budget.pruning.stubs} old tool result{budget.pruning.stubs === 1 ? '' : 's'} can be stubbed ({tokens(budget.pruning.stubReclaimTokens)} tokens){budget.pruning.summaryReclaimTokens ? `, plus the oldest span summarised (${tokens(budget.pruning.summaryReclaimTokens)} tokens)` : ''}.</p>
                <p>Projected after pruning: {tokens(budget.pruning.projectedTokens)} tokens{budget.pruning.overBudgetAfter ? ' — still over budget' : ''}.</p>
            </div>
        </div>
    );
}
