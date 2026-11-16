/** The stored harness as a layered phase graph. Pure rendering over the API's DAG; nothing runs. */
import { useState } from 'react';
import { NetworkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Notice } from '@/components/app/kit';
import { str } from '@/lib/studio';
import { cn } from '@/lib/utils';
import { harnessApi } from './harness-tools';

interface DagNode {
    id: string;
    name: string;
    role: string;
    level: number;
    requires: string[];
    tools: string[];
    budgets: { maxSteps: number; maxMinutes: number; maxTokens: number; maxCostUsd: number };
    unreachable: boolean;
    cyclic: boolean;
}

interface Dag {
    nodes: DagNode[];
    edges: Array<{ from: string; to: string }>;
    levels: string[][];
    cycles: string[][];
    cyclic: string[];
    unreachable: string[];
    missingRequires: Array<{ phaseId: string; requires: string[] }>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

function budgetLine(budgets: DagNode['budgets']): string {
    const parts = [
        budgets.maxSteps ? `${budgets.maxSteps} steps` : '',
        budgets.maxMinutes ? `${budgets.maxMinutes} min` : '',
        budgets.maxTokens ? `${budgets.maxTokens} tokens` : '',
        budgets.maxCostUsd ? `$${budgets.maxCostUsd}` : '',
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'no budget';
}

/** Layered graph with click-to-trace: a node highlights what it needs and what needs it. */
export function HarnessDagPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [dag, setDag] = useState<Dag | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const report = await harnessApi.dag({ document: { scope, key, version } });
            setDag(report.dag as Dag);
            setSelected(null);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const nodesById = new Map((dag?.nodes ?? []).map((node) => [node.id, node]));
    const node = selected ? nodesById.get(selected) ?? null : null;
    const dependencies = node ? (dag?.edges ?? []).filter((edge) => edge.to === node.id).map((edge) => edge.from) : [];
    const dependents = node ? (dag?.edges ?? []).filter((edge) => edge.from === node.id).map((edge) => edge.to) : [];

    return (
        <section className="grid gap-2 rounded-md border p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><NetworkIcon className="size-4" /> Phase graph</p>
            <p className="text-xs text-muted-foreground">Phases by dependency layer. Click a phase to trace its prerequisites and dependents; cycles and unreachable phases are flagged.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                <NetworkIcon /> {busy ? 'Reading phases…' : 'Show graph'}
            </Button>
            {error ? <Notice tone="err" title="Could not read the phase graph">{error}</Notice> : null}
            {dag ? (
                <div className="grid gap-3">
                    {dag.cycles.length ? (
                        <Notice tone="err" title="Dependency cycle">
                            {dag.cycles.map((cycle) => cycle.join(' → ')).join('; ')}. Every phase in a cycle is unreachable.
                        </Notice>
                    ) : null}
                    {dag.unreachable.length && dag.cycles.length === 0 ? (
                        <Notice tone="warn" title="Unreachable phases">{dag.unreachable.join(', ')}</Notice>
                    ) : null}
                    {dag.missingRequires.length ? (
                        <Notice tone="warn" title="Unknown dependency">
                            {dag.missingRequires.map((entry) => `${entry.phaseId} requires ${entry.requires.join(', ')}`).join('; ')}
                        </Notice>
                    ) : null}
                    <div className="overflow-x-auto pb-1">
                        <div className="flex min-w-fit items-start gap-3">
                            {dag.levels.map((ids, level) => (
                                <div key={level} className="grid w-56 shrink-0 content-start gap-2">
                                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Layer {level}</p>
                                    {ids.map((id) => {
                                        const entry = nodesById.get(id);
                                        if (!entry) return null;
                                        return (
                                            <button
                                                key={id}
                                                type="button"
                                                aria-pressed={selected === id}
                                                onClick={() => setSelected(selected === id ? null : id)}
                                                className={cn(
                                                    'grid gap-1 rounded-md border bg-card px-2 py-2 text-left text-xs transition-colors hover:bg-muted/50',
                                                    entry.unreachable && 'border-destructive/60',
                                                    entry.cyclic && 'border-warning/70',
                                                    selected === id && 'ring-2 ring-ring',
                                                )}
                                            >
                                                <span className="flex items-center gap-1.5">
                                                    <span className="font-medium">{entry.id}</span>
                                                    {entry.cyclic ? <Badge variant="outline" className="text-warning">cycle</Badge> : null}
                                                    {entry.unreachable && !entry.cyclic ? <Badge variant="outline" className="text-destructive">unreachable</Badge> : null}
                                                </span>
                                                <span className="text-muted-foreground">{entry.name} · {entry.role}</span>
                                                <span className="text-muted-foreground">{entry.tools.length ? entry.tools.join(', ') : 'runtime tools'}</span>
                                                <span className="text-muted-foreground">{budgetLine(entry.budgets)}</span>
                                            </button>
                                        );
                                    })}
                                    {ids.length === 0 ? <span className="text-xs text-muted-foreground">empty</span> : null}
                                </div>
                            ))}
                        </div>
                    </div>
                    {node ? (
                        <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-xs">
                            <p className="text-sm font-medium">{node.id} · {str(node.name)}</p>
                            <p><span className="text-muted-foreground">Role:</span> {node.role}</p>
                            <p><span className="text-muted-foreground">Requires:</span> {dependencies.length ? dependencies.join(', ') : 'nothing (entry phase)'}</p>
                            <p><span className="text-muted-foreground">Unblocks:</span> {dependents.length ? dependents.join(', ') : 'nothing'}</p>
                            <p><span className="text-muted-foreground">Tools:</span> {node.tools.length ? node.tools.join(', ') : 'runtime defaults'}</p>
                            <p><span className="text-muted-foreground">Budget:</span> {budgetLine(node.budgets)}</p>
                            {node.cyclic ? <Notice tone="err" title="In a cycle">This phase can never run until the cycle is broken.</Notice> : null}
                            {node.unreachable && !node.cyclic ? <Notice tone="warn" title="Unreachable">No entry phase leads here.</Notice> : null}
                        </div>
                    ) : (
                        <p className="text-xs text-muted-foreground">{dag.nodes.length} phase{dag.nodes.length === 1 ? '' : 's'} in {dag.levels.length} layer{dag.levels.length === 1 ? '' : 's'}.</p>
                    )}
                </div>
            ) : null}
        </section>
    );
}
