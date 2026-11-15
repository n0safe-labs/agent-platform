import { useMemo, useState } from 'react';
import { RotateCcwIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Notice } from '@/components/app/kit';
import { NumberField } from '@/components/typed/number-field';
import { formatContext } from '@/lib/field-options';
import { contextBudget, DEFAULT_BUDGET_HINTS, type BudgetHints } from '@/lib/memory-context';
import type { MemoryRecord } from '@/lib/memory';

const COLORS: Record<string, string> = {
    system: 'bg-sky-500',
    instructions: 'bg-violet-500',
    standards: 'bg-emerald-500',
    skills: 'bg-amber-500',
    memory: 'bg-rose-500',
    history: 'bg-slate-400',
};

/**
 * A static estimate of what fills the window. Only the project instructions are measured; every other row is a hint a
 * person can change, and the UI says so instead of presenting it as a reading from the runtime.
 */
export function ContextBudgetView({ instructions, memories, scopes }: { instructions: string; memories: readonly MemoryRecord[]; scopes: readonly string[] }) {
    const [hints, setHints] = useState<BudgetHints>(DEFAULT_BUDGET_HINTS);
    const budget = useMemo(() => contextBudget({ instructions, memories, scopes, hints }), [instructions, memories, scopes, hints]);
    const scale = Math.max(budget.window, budget.total, 1);
    const set = <K extends keyof BudgetHints,>(key: K) => (value: number | null) => {
        if (value !== null) setHints((current) => ({ ...current, [key]: value }));
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    Context budget
                    <Badge variant="outline">Estimate</Badge>
                </CardTitle>
                <CardDescription>
                    An estimate of what a run carries before it starts. Project instructions are measured from their stored text; the other rows are editable hints,
                    not readings from the worker.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`Estimated context use: about ${formatContext(budget.total)} of ${formatContext(budget.window)} tokens`}>
                    {budget.rows.map((row) => (
                        <div
                            key={row.key}
                            className={COLORS[row.key]}
                            style={{ width: `${(row.tokens / scale) * 100}%` }}
                            title={`${row.label}: about ${row.tokens.toLocaleString()} tokens`}
                        />
                    ))}
                </div>
                <p className="text-sm text-muted-foreground">
                    {budget.over
                        ? `The estimate is ${formatContext(-budget.remaining)} tokens over the ${formatContext(budget.window)} window.`
                        : `About ${formatContext(budget.remaining)} tokens left of a ${formatContext(budget.window)} window.`}
                </p>
                {budget.over ? <Notice tone="err" title="Over the context window">A run with this much context would be truncated or refused. Lower a hint, shorten the instructions, or choose a bigger window.</Notice> : null}

                <ul className="grid gap-2">
                    {budget.rows.map((row) => (
                        <li key={row.key} className="grid grid-cols-[auto_1fr_auto] items-start gap-x-2 gap-y-0.5">
                            <span className={`mt-1.5 size-2.5 rounded-full ${COLORS[row.key]}`} aria-hidden="true" />
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-medium">{row.label}</span>
                                    <Badge variant="outline">{row.editable ? 'Hint' : 'Measured'}</Badge>
                                </div>
                                <p className="text-xs text-muted-foreground">{row.detail}</p>
                            </div>
                            <div className="text-right">
                                <div className="text-sm tabular-nums">≈ {formatContext(row.tokens)}</div>
                                <div className="text-xs text-muted-foreground tabular-nums">{Math.round((row.tokens / scale) * 100)}%</div>
                            </div>
                        </li>
                    ))}
                </ul>

                <div className="grid gap-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-medium">Budget hints</p>
                        <Button size="sm" variant="ghost" onClick={() => setHints(DEFAULT_BUDGET_HINTS)}><RotateCcwIcon />Reset</Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        <NumberField label="System prompt" value={hints.systemPrompt} onChange={set('systemPrompt')} min={0} max={100_000} unit="tokens" hint="The runtime's tools and instructions, not readable here." />
                        <NumberField label="Standard files" value={hints.standardsChars} onChange={set('standardsChars')} min={0} max={100_000} unit="chars" hint="The ceiling the worker keeps from repository guidance." />
                        <NumberField label="Skills listed" value={hints.skillsCount} onChange={set('skillsCount')} min={0} max={200} unit="skills" hint="Only the name and description are indexed up front." />
                        <NumberField label="Memory offered" value={hints.memoryTokens} onChange={set('memoryTokens')} min={0} max={200_000} unit="tokens" hint={`${budget.memoryAvailable.toLocaleString()} tokens of memory are in scope; this caps what is offered.`} />
                        <NumberField label="Recent history" value={hints.recentHistory} onChange={set('recentHistory')} min={0} max={400_000} unit="tokens" hint="Earlier turns and tool results replayed to the agent." />
                        <NumberField label="Context window" value={hints.window} onChange={set('window')} min={1_000} max={2_000_000} unit="tokens" hint="The model's window. Change it if the run uses another model." />
                    </div>
                    <p className="text-xs text-muted-foreground">Token counts use a rough four characters per token. They are not billing or runtime measurements.</p>
                </div>
            </CardContent>
        </Card>
    );
}
