import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { MessageSquareTextIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { StatusBadge } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import { toTone } from '@/components/session/summary';
import type { JobDetail } from '@/components/session/use-job-session';
import { TellAgent } from '@/components/tell-agent';
import { useAuth } from '@/lib/auth';
import { stateMeta, TERMINAL_STATES } from '@/lib/format';
import { latestChildUpdates, type ChildUpdate } from '@/lib/job-cockpit';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';

function DockCard({ child, update, canWrite }: { child: JobDetail; update: ChildUpdate | undefined; canWrite: boolean }) {
    const [tellOpen, setTellOpen] = useState(false);
    const meta = stateMeta(child);
    const terminal = TERMINAL_STATES.includes(child.state);
    const title = child.issueTitle ?? child.sourceRef;
    const at = update?.at ?? child.finishedAt ?? child.startedAt ?? child.createdAt;
    return (
        <li className="w-56 shrink-0 rounded-md border bg-card p-2">
            <div className="flex items-center gap-1.5">
                <span className={cn('size-2 shrink-0 rounded-full', meta.tone === 'err' ? 'bg-destructive' : meta.tone === 'warn' ? 'bg-warning' : meta.tone === 'ok' ? 'bg-success' : meta.live ? 'animate-pulse bg-info motion-reduce:animate-none' : 'bg-muted-foreground')} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium" title={title}>{title}</span>
                <StatusBadge tone={toTone(meta.tone)} pulse={meta.live} className="shrink-0">{meta.label}</StatusBadge>
            </div>
            <p className="mt-1 truncate text-[11px] text-muted-foreground" title={update?.message ?? child.failureMessage ?? meta.label}>
                {update?.message ?? child.failureMessage ?? (terminal ? meta.label : 'No update yet')}
            </p>
            <div className="mt-1.5 flex items-center gap-1">
                <RelTime iso={at} className="text-[10px] text-muted-foreground" />
                <span className="ml-auto flex gap-0.5">
                    {!terminal ? (
                        <Popover open={tellOpen} onOpenChange={setTellOpen}>
                            <PopoverTrigger asChild>
                                <Button size="xs" variant="outline" aria-label={`Tell sub-agent ${title}`}><MessageSquareTextIcon />Tell</Button>
                            </PopoverTrigger>
                            <PopoverContent side="top" align="end" className="w-[min(22rem,calc(100vw-2rem))]">
                                <TellAgent jobId={child.id} canWrite={canWrite} bare onSent={() => setTellOpen(false)} />
                            </PopoverContent>
                        </Popover>
                    ) : null}
                    <Button asChild size="xs" variant="ghost"><Link to="/jobs/$jobId" params={{ jobId: child.id }} aria-label={`Open ${title}`}>Open</Link></Button>
                </span>
            </div>
        </li>
    );
}

/** The rail's bottom dock: the sub-agents this job started, their latest update, and a way to steer them. */
export function JobDock({ children, events }: { children: JobDetail[]; events: JobEvent[] }) {
    const { canWrite } = useAuth();
    const updates = useMemo(() => latestChildUpdates(events), [events]);
    if (!children.length) return null;
    const running = children.filter((child) => !TERMINAL_STATES.includes(child.state)).length;
    return (
        <section className="shrink-0 border-t bg-card/95 p-2" aria-label="Background sub-agents">
            <div className="flex items-baseline justify-between gap-2 px-1 pb-1.5">
                <h3 className="text-xs font-medium">Background</h3>
                <span className="text-[10px] text-muted-foreground">{running ? `${running} running` : `${children.length} finished`}</span>
            </div>
            <ul className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
                {children.map((child) => <DockCard key={child.id} child={child} update={updates[child.id]} canWrite={canWrite} />)}
            </ul>
        </section>
    );
}
