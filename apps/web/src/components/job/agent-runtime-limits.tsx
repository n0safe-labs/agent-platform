import { useMemo } from 'react';
import { GaugeIcon } from 'lucide-react';
import { DataSourceBadge, countSource } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

type BudgetRow = { tool: string; calls: number; ms: number; callLimit?: number; timeLimit?: number; callsPct?: number; timePct?: number; warned?: boolean };
type Citation = { citation: string; score: number };
type Snapshot = { path: string; bytes: number; existed: boolean };
type OutputDiff = { command: string; summary: string; errors: number };
type Switch = { from: string; to: string; reason?: string };

export type RuntimeLimits = {
    budgets: { warnAt: number; refused: number; tools: BudgetRow[] } | null;
    retrieval: { tokens: number | null; budgetTokens: number | null; dropped: number; citations: Citation[] } | null;
    snapshots: { files: Snapshot[]; totalBytes: number | null } | null;
    outputDiffs: { diffs: OutputDiff[] } | null;
    fallback: { switches: Switch[] } | null;
};

const fence = (tag: string) => new RegExp('```' + tag + '\\s*\\n([\\s\\S]*?)```');

function latest<T>(session: Pick<Session, 'items'>, key: string, tag: string): T | null {
    const pattern = fence(tag);
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== key || typeof item.card.body !== 'string') continue;
        const match = pattern.exec(item.card.body);
        if (!match) continue;
        try {
            return JSON.parse(match[1]) as T;
        } catch {
            // Ignore a truncated card and keep looking.
        }
    }
    return null;
}

/** The run's limit cards from the session: budgets, retrieval, edit snapshots, output diffs and the model fallback. */
export function runtimeLimitsOf(session: Pick<Session, 'items'>): RuntimeLimits | null {
    const budgets = latest<{ warnAt?: number; refused?: number; tools?: BudgetRow[] }>(session, 'tool-budgets', 'agent-tool-budgets');
    const retrieval = latest<{ tokens?: number; budgetTokens?: number; dropped?: number; citations?: Citation[] }>(session, 'retrieval', 'agent-retrieval');
    const snapshots = latest<{ files?: Snapshot[]; totalBytes?: number }>(session, 'edit-snapshots', 'agent-edit-snapshots');
    const outputDiffs = latest<{ diffs?: OutputDiff[] }>(session, 'command-output-diff', 'agent-output-diffs');
    const fallback = latest<{ switches?: Switch[] }>(session, 'model-fallback', 'agent-model-fallback');
    const limits: RuntimeLimits = {
        budgets: budgets && Array.isArray(budgets.tools) ? { warnAt: budgets.warnAt ?? 0.8, refused: budgets.refused ?? 0, tools: budgets.tools } : null,
        retrieval: retrieval && Array.isArray(retrieval.citations) ? {
            tokens: typeof retrieval.tokens === 'number' ? retrieval.tokens : null,
            budgetTokens: typeof retrieval.budgetTokens === 'number' ? retrieval.budgetTokens : null,
            dropped: retrieval.dropped ?? 0,
            citations: retrieval.citations,
        } : null,
        snapshots: snapshots && Array.isArray(snapshots.files) ? {
            files: snapshots.files,
            totalBytes: typeof snapshots.totalBytes === 'number' ? snapshots.totalBytes : null,
        } : null,
        outputDiffs: outputDiffs && Array.isArray(outputDiffs.diffs) ? { diffs: outputDiffs.diffs } : null,
        fallback: fallback && Array.isArray(fallback.switches) && fallback.switches.length ? { switches: fallback.switches } : null,
    };
    return limits.budgets || limits.retrieval || limits.snapshots || limits.outputDiffs || limits.fallback ? limits : null;
}

const kb = (bytes: number) => (bytes >= 1024 ? `${Math.round(bytes / 1024)}KB` : `${bytes}B`);
const percent = (value: number) => `${Math.round(value * 100)}%`;
const section = 'grid gap-1 rounded-md border bg-muted/30 p-2 text-xs';

/** The guards a run spent: tool quotas, retrieved chunks, backed-up files, repeat-command diffs and any model switch. */
export function AgentRuntimeLimits({ session }: { session: Session }) {
    const limits = useMemo(() => runtimeLimitsOf(session), [session]);
    if (!limits) return <EmptyState icon={<GaugeIcon />} title="No runtime limits recorded">Tool budgets, retrieval citations, edit backups, command-output diffs and a model fallback show up here when the run uses them.</EmptyState>;
    return (
        <div className="grid gap-3 text-sm">
            {limits.budgets?.tools.length ? (
                <section className={cn(section, limits.budgets.refused ? 'border-warning/40' : '')} aria-label="Tool budgets">
                    <h3 className="flex flex-wrap items-center gap-1.5 font-medium">Tool budgets <DataSourceBadge source="measured" detail="Call and time counts recorded by the runtime." /></h3>
                    {limits.budgets.tools.map((row) => {
                        const used = Math.max(row.callsPct ?? 0, row.timePct ?? 0);
                        return (
                            <p key={row.tool} className="flex min-w-0 items-baseline justify-between gap-2 text-muted-foreground">
                                <span className="min-w-0 truncate font-mono" title={row.tool}>{row.tool}</span>
                                <span className={cn('shrink-0', used >= limits.budgets!.warnAt && 'text-warning')}>
                                    {row.calls} call{row.calls === 1 ? '' : 's'}{row.callLimit ? `/${row.callLimit}` : ''}
                                    {row.timeLimit ? ` · ${Math.round(row.ms / 1000)}s/${Math.round(row.timeLimit / 1000)}s` : ''}
                                </span>
                            </p>
                        );
                    })}
                    {limits.budgets.refused ? <p className="text-warning">{limits.budgets.refused} call{limits.budgets.refused === 1 ? '' : 's'} refused at the quota.</p> : null}
                </section>
            ) : null}
            {limits.retrieval ? (
                <section className={section} aria-label="Repository retrieval">
                    <h3 className="flex flex-wrap items-center gap-1.5 font-medium">
                        Retrieved for the task ({limits.retrieval.tokens ?? '—'} / {limits.retrieval.budgetTokens ?? '—'} tokens)
                        <DataSourceBadge source={countSource(limits.retrieval.tokens)} detail="Retrieval counts reported by the runtime." />
                    </h3>
                    {limits.retrieval.citations.slice(0, 8).map((entry) => (
                        <p key={entry.citation} className="break-all font-mono text-muted-foreground" title={entry.citation}>{entry.citation} · {entry.score.toFixed(2)}</p>
                    ))}
                    {limits.retrieval.dropped ? <p className="text-muted-foreground">{limits.retrieval.dropped} more chunk{limits.retrieval.dropped === 1 ? '' : 's'} did not fit the budget.</p> : null}
                </section>
            ) : null}
            {limits.snapshots?.files.length ? (
                <section className={section} aria-label="Edit snapshots">
                    <h3 className="flex flex-wrap items-center gap-1.5 font-medium">
                        Edits backed up ({limits.snapshots.files.length} files, {limits.snapshots.totalBytes === null ? 'size not reported' : kb(limits.snapshots.totalBytes)})
                        <DataSourceBadge source={countSource(limits.snapshots.totalBytes)} detail="Snapshot counts reported by the runtime." />
                    </h3>
                    {limits.snapshots.files.slice(0, 10).map((file) => (
                        <p key={file.path} className="flex min-w-0 items-baseline justify-between gap-2 text-muted-foreground">
                            <span className="min-w-0 truncate font-mono" title={file.path}>{file.path}</span>
                            <span className="shrink-0">{file.existed ? 'modified' : 'created'}{file.bytes ? ` · ${kb(file.bytes)}` : ''}</span>
                        </p>
                    ))}
                </section>
            ) : null}
            {limits.outputDiffs?.diffs.length ? (
                <section className={cn(section, limits.outputDiffs.diffs.some((diff) => diff.errors) ? 'border-warning/40' : '')} aria-label="Command output diffs">
                    <h3 className="font-medium">Repeat command output changed ({limits.outputDiffs.diffs.length})</h3>
                    {limits.outputDiffs.diffs.slice(0, 6).map((diff) => (
                        <p key={`${diff.command}-${diff.summary}`} className="flex flex-wrap gap-x-1 text-muted-foreground"><span className="min-w-0 break-all font-mono">{diff.command}</span> · {diff.summary}</p>
                    ))}
                </section>
            ) : null}
            {limits.fallback ? (
                <section className={cn(section, 'border-warning/40')} aria-label="Model fallback">
                    <h3 className="font-medium">Model fallback</h3>
                    {limits.fallback.switches.map((entry) => (
                        <p key={`${entry.from}-${entry.to}`} className="text-muted-foreground">
                            <span className="font-mono">{entry.from}</span> → <span className="font-mono">{entry.to}</span>{entry.reason ? ` (${entry.reason})` : ''}
                        </p>
                    ))}
                </section>
            ) : null}
            {limits.budgets?.tools.length ? <p className="text-[11px] text-muted-foreground">Warning at {percent(limits.budgets.warnAt)}; a call at 100% of its quota is refused.</p> : null}
        </div>
    );
}
