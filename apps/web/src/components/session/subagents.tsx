import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronRightIcon, ExternalLinkIcon, GitForkIcon, PlusCircleIcon, ShieldOffIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { Progress } from '@n0safe-labs/ui/components/shadcn/progress';
import { EmptyState, StatusBadge } from '@/components/app/kit';
import { ROLE_LABEL, stateMeta, duration } from '@/lib/format';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { elapsedMs, toTone } from './summary';
import type { JobDetail } from './use-job-session';

export const childStats = (children: JobDetail[]) => ({
    total: children.length,
    done: children.filter((child) => child.state === 'SUCCEEDED').length,
    failed: children.filter((child) => child.state === 'FAILED' || child.state === 'TIMED_OUT' || child.state === 'CANCELLED').length,
});

function ChildRow({ child, now, renderSession }: { child: JobDetail; now: number; renderSession: (child: JobDetail) => ReactNode }) {
    const meta = stateMeta(child);
    const took = elapsedMs(child, now);
    return (
        <li className="rounded-lg border bg-card">
            <Collapsible>
                <div className="grid gap-1.5 p-2">
                    <CollapsibleTrigger className="group flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Show the session of ${child.sourceRef}`}>
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                        <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{child.issueTitle ?? child.sourceRef}</span>
                            <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                <Badge variant="outline" className="font-normal">{child.sourcePlugin}</Badge>
                                <span>{child.sourceRef}</span>
                                <Badge variant="secondary" className="font-normal">{ROLE_LABEL[child.role] ?? child.role}</Badge>
                                {took !== null ? <span>{duration(took)}</span> : null}
                            </span>
                        </span>
                    </CollapsibleTrigger>
                    <div className="flex flex-wrap items-center gap-2 pl-7">
                        <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
                        {child.pullRequestUrl ? (
                            <Button asChild size="xs" variant="outline"><a href={child.pullRequestUrl} target="_blank" rel="noreferrer">Pull/merge request <ExternalLinkIcon /></a></Button>
                        ) : null}
                        <Button asChild size="xs" variant="ghost"><Link to="/jobs/$jobId" params={{ jobId: child.id }}>Open page</Link></Button>
                    </div>
                </div>
                {child.failureMessage && child.state !== 'SUCCEEDED' ? <p className="px-3 pb-2 text-xs text-destructive">{child.failureMessage}</p> : null}
                <CollapsibleContent>
                    {/* Mounted only while open: its events are fetched lazily. */}
                    <div className="border-t p-2">{renderSession(child)}</div>
                </CollapsibleContent>
            </Collapsible>
        </li>
    );
}

/** The agent's sub-tasks: progress, each child's own session inline, and why the tree looks the way it does. */
export function SubAgentsPanel({ children, session, now, renderSession }: { children: JobDetail[]; session: Session; now: number; renderSession: (child: JobDetail) => ReactNode }) {
    const stats = childStats(children);
    if (!children.length && !session.issues.length && !session.refused.length) {
        return <EmptyState icon={<GitForkIcon />} title="No sub-agents">This job has not started sub-agents or created follow-up issues.</EmptyState>;
    }
    return (
        <div className="grid gap-4">
            {children.length ? (
                <section className="grid gap-2">
                    <div className="flex items-center justify-between gap-3 text-sm">
                        <h3 className="font-medium">{stats.done} of {stats.total} sub-task{stats.total === 1 ? '' : 's'} done</h3>
                        {stats.failed ? <span className="text-xs text-destructive">{stats.failed} failed or cancelled</span> : null}
                    </div>
                    <Progress value={(stats.done / stats.total) * 100} aria-label="Sub-tasks done" />
                    <ul className="grid gap-2">
                        {children.map((child) => <ChildRow key={child.id} child={child} now={now} renderSession={renderSession} />)}
                    </ul>
                </section>
            ) : null}
            {session.issues.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Issues the agent created</h3>
                    <ul className="grid gap-1.5">
                        {session.issues.map((issue) => (
                            <li key={`${issue.platform}:${issue.repository}#${issue.number}`} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                                <PlusCircleIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                <Badge variant="outline">{issue.platform}</Badge>
                                <span className="min-w-0 break-all">{issue.repository}#{issue.number}</span>
                                {issue.viaLink ? <span className="text-xs text-muted-foreground">via link{issue.viaLink !== 'true' ? ` “${issue.viaLink}”` : ''}</span> : null}
                                {issue.url ? <Button asChild size="xs" variant="ghost" className="ml-auto"><a href={issue.url} target="_blank" rel="noreferrer">Open <ExternalLinkIcon /></a></Button> : null}
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
            {session.refused.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Requests that were refused</h3>
                    <ul className={cn('grid gap-1.5')}>
                        {session.refused.map((entry, index) => (
                            <li key={`${entry.at}-${index}`} className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 px-3 py-1.5 text-sm">
                                <ShieldOffIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                                {entry.message}
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
        </div>
    );
}
