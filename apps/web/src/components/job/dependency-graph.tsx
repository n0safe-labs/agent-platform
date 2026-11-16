import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitForkIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { EmptyState, Notice } from '@/components/app/kit';
import { duration, stateMeta } from '@/lib/format';
import { layoutDependencyGraph, type LaidOutNode } from '@/lib/job-graph';
import { fetchDependencies, type DependencyGraph } from '@/lib/job-observability';
import { cn } from '@/lib/utils';

const NODE_W = 176;
const NODE_H = 58;

const TONE: Record<string, string> = {
    SUCCEEDED: 'border-success/50 bg-success/5',
    FAILED: 'border-destructive/50 bg-destructive/5',
    CANCELLED: 'border-muted-foreground/40 bg-muted/40',
    TIMED_OUT: 'border-destructive/50 bg-destructive/5',
    RUNNING: 'border-info/50 bg-info/5',
    QUEUED: 'border-warning/40 bg-warning/5',
};

function Node({ entry }: { entry: LaidOutNode }) {
    const meta = stateMeta({ state: entry.node.state });
    return (
        <Link
            to="/jobs/$jobId"
            params={{ jobId: entry.id }}
            aria-label={`Job ${entry.id}, ${meta.label}`}
            className={cn(
                'absolute flex flex-col justify-center gap-0.5 rounded-md border bg-card px-2.5 py-1.5 text-xs shadow-sm outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring',
                TONE[entry.node.state] ?? 'border-border',
                entry.focused && 'ring-2 ring-primary',
                entry.critical && 'border-primary',
            )}
            style={{ left: entry.x, top: entry.y, width: NODE_W, height: NODE_H }}
            title={entry.id}
        >
            <span className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] font-medium">{entry.id.slice(0, 8)}</span>
                {entry.critical ? <span className="ml-auto text-[9px] font-medium text-primary">critical</span> : null}
            </span>
            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <Badge variant="outline" className="h-4 px-1 font-normal">{meta.label}</Badge>
                {typeof entry.node.durationMs === 'number' ? <span className="tabular-nums">{duration(entry.node.durationMs)}</span> : null}
                {entry.node.ready === false && entry.node.waiting ? <span className="text-warning">waiting</span> : null}
            </span>
        </Link>
    );
}

/** Blockers left, blocked jobs right; the critical path runs through highlighted nodes and edges. */
export function DependencyGraphPanel({ jobId }: { jobId: string }) {
    const query = useQuery({ queryKey: ['observability', 'dependencies', jobId], queryFn: () => fetchDependencies(jobId), refetchInterval: 20_000, retry: false });
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Laying out dependencies…</p>;
    if (query.isError) return <Notice tone="err" title="Could not load dependencies">{query.error.message}</Notice>;
    const data = query.data as DependencyGraph;
    if (!data.graph.nodes.length && !data.graph.edges.length) {
        return <EmptyState icon={<GitForkIcon />} title="No dependency graph">This job has no blockers and blocks no other job.</EmptyState>;
    }
    const layout = layoutDependencyGraph(data);
    const byId = new Map(layout.nodes.map((entry) => [entry.id, entry]));
    return (
        <section className="grid gap-2" aria-label="Dependency graph">
            <div className="flex flex-wrap items-center gap-2">
                <GitForkIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Dependency graph</h3>
                <span className="text-[11px] text-muted-foreground tabular-nums">{layout.nodes.length} job{layout.nodes.length === 1 ? '' : 's'} · {layout.edges.length} edge{layout.edges.length === 1 ? '' : 's'}</span>
                {layout.criticalPath.length > 1 ? (
                    <Badge variant="secondary" className="ml-auto">Critical path · {duration(data.graph.criticalPathDurationMs ?? 0)}</Badge>
                ) : null}
            </div>
            {layout.cycles.length ? (
                <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive" role="alert">
                    <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>Dependency cycle: {layout.cycles.map((cycle) => cycle.map((id) => id.slice(0, 8)).join(' → ')).join('; ')}. Break one edge before the work can start.</span>
                </div>
            ) : null}
            <div className="overflow-x-auto rounded-md border bg-muted/10">
                <div className="relative" style={{ width: layout.width, height: layout.height }}>
                    <svg className="absolute inset-0 overflow-visible" width={layout.width} height={layout.height} aria-hidden="true">
                        <defs>
                            <marker id="dep-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                                <path d="M0 0 L8 4 L0 8 z" className="fill-muted-foreground" />
                            </marker>
                        </defs>
                        {layout.edges.map((edge) => {
                            const from = byId.get(edge.from);
                            const to = byId.get(edge.to);
                            if (!from || !to) return null;
                            const x1 = from.x + NODE_W;
                            const y1 = from.y + NODE_H / 2;
                            const x2 = to.x;
                            const y2 = to.y + NODE_H / 2;
                            const mid = (x1 + x2) / 2;
                            return (
                                <path
                                    key={`${edge.from}-${edge.to}`}
                                    d={edge.back ? `M ${x1} ${y1} C ${x1 + 40} ${y1 - 60}, ${x2 - 40} ${y2 + 60}, ${x2} ${y2}` : `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                                    fill="none"
                                    className={edge.back ? 'stroke-destructive' : edge.critical ? 'stroke-primary' : 'stroke-muted-foreground/50'}
                                    strokeWidth={edge.back || edge.critical ? 1.8 : 1.2}
                                    strokeDasharray={edge.back ? '4 3' : undefined}
                                    markerEnd="url(#dep-arrow)"
                                />
                            );
                        })}
                    </svg>
                    {layout.nodes.map((entry) => <Node key={entry.id} entry={entry} />)}
                </div>
            </div>
            <p className="text-[11px] text-muted-foreground">Arrows run from a blocker to the job it blocks. Dashed red edges close a cycle; the thicker path is the longest chain of waits.</p>
        </section>
    );
}
