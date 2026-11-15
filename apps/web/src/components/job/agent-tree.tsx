import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRightIcon, NetworkIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import { toTone } from '@/components/session/summary';
import type { JobDetail } from '@/components/session/use-job-session';
import { ROLE_LABEL, stateMeta } from '@/lib/format';
import { buildAgentTree, type AgentTreeNode } from '@/lib/job-cockpit';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';

function NodeRow({ node, relation }: { node: AgentTreeNode; relation: string }) {
    const meta = stateMeta(node);
    return (
        <div className={cn('flex min-w-0 items-center gap-2 rounded-md border bg-card p-2', node.kind === 'current' && 'border-info/50 bg-info/5')}>
            <span className={cn('size-2 shrink-0 rounded-full', meta.tone === 'err' ? 'bg-destructive' : meta.tone === 'warn' ? 'bg-warning' : meta.tone === 'ok' ? 'bg-success' : meta.live ? 'animate-pulse bg-info motion-reduce:animate-none' : 'bg-muted-foreground')} aria-hidden="true" />
            <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" title={node.title}>{node.title}</span>
                <span className="block truncate text-[11px] text-muted-foreground">{relation}{node.role ? ` · ${ROLE_LABEL[node.role] ?? node.role}` : ''}</span>
            </span>
            <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
            {node.kind !== 'current' ? (
                <Button asChild size="xs" variant="ghost"><Link to="/jobs/$jobId" params={{ jobId: node.id }}>Open</Link></Button>
            ) : null}
        </div>
    );
}

/** The parent, this job and its sub-agents, plus the edges the event payloads prove (spawns, updates, messages). */
export function AgentTree({ job, parent, children, events }: { job: JobDetail; parent: JobDetail | null; children: JobDetail[]; events: JobEvent[] }) {
    const tree = useMemo(() => buildAgentTree({ job, parent, children, events }), [job, parent, children, events]);
    if (!parent && !children.length) return null;
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    const connections = tree.edges.filter((edge) => edge.kind !== 'spawn');
    const current = byId.get(job.id);
    const parentNode = parent ? byId.get(parent.id) : null;
    const childNodes = tree.nodes.filter((node) => node.kind === 'child');
    return (
        <section className="grid gap-2" aria-label="Agent tree">
            <h3 className="flex items-center gap-1.5 text-sm font-medium"><NetworkIcon className="size-3.5" aria-hidden="true" />Agent tree</h3>
            <div className="grid gap-1.5">
                {parentNode ? (
                    <>
                        <NodeRow node={parentNode} relation="Parent job" />
                        <div className="ml-5 h-2 border-l" aria-hidden="true" />
                    </>
                ) : null}
                {current ? <NodeRow node={current} relation={parentNode ? 'Sub-agent of the job above' : 'This job'} /> : null}
                {childNodes.length ? (
                    <ul className="ml-5 grid gap-1.5 border-l pl-3" aria-label="Sub-agents">
                        {childNodes.map((node) => <li key={node.id}><NodeRow node={node} relation="Sub-agent" /></li>)}
                    </ul>
                ) : <p className="ml-5 text-xs text-muted-foreground">No sub-agents yet.</p>}
            </div>
            {connections.length ? (
                <div className="grid gap-1">
                    <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Messages and updates</h4>
                    <ul className="grid gap-1">
                        {connections.map((edge) => (
                            <li key={edge.id} className="flex min-w-0 items-start gap-1.5 text-xs">
                                <span className="min-w-0 flex-1 break-words">
                                    <span className="font-medium">{byId.get(edge.from)?.title ?? 'Another job'}</span>
                                    <ArrowRightIcon className="mx-1 inline size-3 text-muted-foreground" aria-hidden="true" />
                                    <span className="font-medium">{byId.get(edge.to)?.title ?? 'another job'}</span>
                                    <span className="block truncate text-muted-foreground" title={edge.label}>{edge.label}{edge.kind === 'message' && edge.count > 1 ? ` · ${edge.count} messages` : ''}</span>
                                </span>
                                <RelTime iso={edge.at} className="shrink-0 text-[10px] text-muted-foreground" />
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </section>
    );
}
