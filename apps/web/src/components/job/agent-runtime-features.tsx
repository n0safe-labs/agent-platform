import { useMemo } from 'react';
import { ShieldCheckIcon } from 'lucide-react';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

export type Repair = { tool: string; field: string; kind: string; from?: string; to?: string; step?: number };
export type OutputSummary = { tool: string; chars: number; lines: number; errors: number; rawPath?: string; step?: number };
export type Downgrade = { phase: string | null; from: string; to: string; reason: string; step?: number };
export type FailureWarning = { ids: string[]; reasons?: string[]; step?: number };
export type TestFix = { triggered: boolean; remaining: number; commands?: string[] };
export type RuntimeFeatures = {
    repairs: Repair[];
    summaries: OutputSummary[];
    downgrades: Downgrade[];
    failures: FailureWarning[];
    testFix?: TestFix;
};

const FENCE = /```agent-runtime-features\s*\n([\s\S]*?)```/;

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The latest runtime-safeguard payload the native agent emitted, or null. */
export function runtimeFeaturesOf(session: Pick<Session, 'items'>): RuntimeFeatures | null {
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== 'runtime-features' || typeof item.card.body !== 'string') continue;
        const match = FENCE.exec(item.card.body);
        if (!match) continue;
        try {
            const parsed = JSON.parse(match[1]) as Record<string, unknown>;
            const features: RuntimeFeatures = {
                repairs: list<Repair>(parsed.repairs),
                summaries: list<OutputSummary>(parsed.summaries),
                downgrades: list<Downgrade>(parsed.downgrades),
                failures: list<FailureWarning>(parsed.failures),
                ...(parsed.testFix && typeof parsed.testFix === 'object' ? { testFix: parsed.testFix as TestFix } : {}),
            };
            const any = features.repairs.length || features.summaries.length || features.downgrades.length || features.failures.length || features.testFix;
            if (any) return features;
        } catch {
            // The previous valid payload stays visible.
        }
    }
    return null;
}

const chars = (value: number) => (value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : String(value));

const section = 'grid min-w-0 gap-1 rounded-md border bg-muted/30 p-2 text-xs';

/** What the runtime's safeguards did during the run: repairs, output digests, model switches, warnings and the test-fix loop. */
export function AgentRuntimeFeatures({ session }: { session: Session }) {
    const features = useMemo(() => runtimeFeaturesOf(session), [session]);
    if (!features) return <EmptyState icon={<ShieldCheckIcon />} title="No runtime safeguards yet">Arguments repaired, oversized outputs summarised, a cheaper model phase, a failure warning or the test-fix loop show up here.</EmptyState>;
    return (
        <div className="grid gap-3 text-sm">
            {features.repairs.length ? (
                <section className={section} aria-label="Repaired tool arguments">
                    <h3 className="font-medium">Arguments repaired before dispatch ({features.repairs.length})</h3>
                    {features.repairs.map((repair, index) => (
                        <p key={`${repair.tool}-${repair.field}-${index}`} className="break-words text-muted-foreground">
                            <span className="font-mono">{repair.tool}</span> · {repair.field || 'payload'} · {repair.kind}
                            {repair.from || repair.to ? ` (${repair.from ?? '…'} → ${repair.to ?? '…'})` : ''}
                        </p>
                    ))}
                </section>
            ) : null}
            {features.summaries.length ? (
                <section className={section} aria-label="Summarised tool outputs">
                    <h3 className="flex flex-wrap items-center gap-1.5 font-medium">
                        Oversized outputs summarised ({features.summaries.length})
                        <DataSourceBadge source="measured" detail="Character and line counts from the runtime." />
                    </h3>
                    {features.summaries.map((summary, index) => (
                        <p key={`${summary.tool}-${index}`} className="break-words text-muted-foreground">
                            <span className="font-mono">{summary.tool}</span> · {chars(summary.chars)} chars, {summary.lines} lines{summary.errors ? `, ${summary.errors} error line${summary.errors === 1 ? '' : 's'}` : ''}
                            {summary.rawPath ? <> · raw at <span className="break-all font-mono" title={summary.rawPath}>{summary.rawPath}</span></> : null}
                        </p>
                    ))}
                </section>
            ) : null}
            {features.downgrades.length ? (
                <section className={section} aria-label="Cost-aware model switches">
                    <h3 className="font-medium">Cost-aware model switches ({features.downgrades.length})</h3>
                    {features.downgrades.map((downgrade, index) => (
                        <p key={`${downgrade.to}-${index}`} className="break-words text-muted-foreground">
                            {downgrade.phase ?? 'low-risk'} phase: <span className="font-mono">{downgrade.from}</span> → <span className="font-mono">{downgrade.to}</span> ({downgrade.reason})
                        </p>
                    ))}
                </section>
            ) : null}
            {features.failures.length ? (
                <section className={cn(section, 'border-warning/40')} aria-label="Failure memory warnings">
                    <h3 className="font-medium">Failure-memory warnings ({features.failures.length})</h3>
                    {features.failures.map((failure, index) => (
                        <p key={`${failure.ids.join('-')}-${index}`} className="break-words text-muted-foreground">
                            warned before a risky call: <span className="font-mono">{failure.ids.join(', ')}</span>
                            {failure.reasons?.length ? ` (${failure.reasons.join('; ')})` : ''}
                        </p>
                    ))}
                </section>
            ) : null}
            {features.testFix ? (
                <section className={cn(section, features.testFix.remaining ? 'border-warning/40' : '')} aria-label="Test-fix loop">
                    <h3 className="font-medium">Test-fix loop</h3>
                    <p className="text-muted-foreground">
                        {features.testFix.triggered ? 'One repair turn ran on failing targeted checks.' : 'No targeted check failed.'}
                        {features.testFix.remaining ? ` ${features.testFix.remaining} failure${features.testFix.remaining === 1 ? '' : 's'} remain and are stated in the final answer.` : ''}
                    </p>
                    {features.testFix.commands?.length ? <p className="break-all font-mono text-muted-foreground">{features.testFix.commands.join(', ')}</p> : null}
                </section>
            ) : null}
        </div>
    );
}
