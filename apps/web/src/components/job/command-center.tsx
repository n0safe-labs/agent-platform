import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRightIcon, CheckCircle2Icon, CoinsIcon, CopyIcon, ExternalLinkIcon, GitPullRequestIcon, MessageSquareTextIcon, RotateCcwIcon, SparklesIcon, TicketIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge, toast } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import type { JobDetail, JobSessionData } from '@/components/session/use-job-session';
import { failureAction, deriveActivity } from '@/lib/job-view';
import { FAILURE_LABEL, ROLE_LABEL, STATE_META, TERMINAL_STATES, duration } from '@/lib/format';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';

const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);
const FAILED = new Set(['FAILED', 'TIMED_OUT', 'CANCELLED']);

function Metric({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
    return (
        <div className="rounded-md border bg-muted/20 px-2 py-1.5" title={hint}>
            <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums">{value}</dd>
        </div>
    );
}

type NextAction = { label: string; hint: string; href?: string; icon: typeof ArrowUpRightIcon };

function nextActionOf(job: JobDetail, live: boolean, pullRequestUrl: string | null): NextAction {
    if (job.state === 'WAITING_FOR_INPUT') return { label: 'Answer the agent', hint: job.waitingFor === 'access' ? 'An administrator must decide on repository access.' : 'The run is waiting on your answer in the session.', icon: MessageSquareTextIcon };
    if (FAILED.has(job.state)) return { label: job.state === 'CANCELLED' ? 'Re-run it' : 'Inspect and retry', hint: failureAction(job.failureKind).hint, icon: RotateCcwIcon };
    if (pullRequestUrl) return { label: 'Review the pull/merge request', hint: 'The draft is published; the result and checks are on the session.', href: pullRequestUrl, icon: GitPullRequestIcon };
    if (live) return { label: 'Watch the run', hint: 'The transcript follows the agent live.', icon: ArrowUpRightIcon };
    if (job.state === 'SUCCEEDED') return { label: 'Read the result', hint: 'The run finished; the summary and artifacts are in the session.', icon: CheckCircle2Icon };
    return { label: 'Open the session', hint: 'Nothing needs a decision right now.', icon: ArrowUpRightIcon };
}

/**
 * The Overview rail's command center: the state, the four numbers that matter (steps, tools, retries, recorded cost),
 * the single next action, the outward links and the last few orchestration notes. The detailed result, artifacts and
 * the per-family actions stay in their own panels below.
 */
export function CommandCenter({ job, data, onOpenSession }: { job: JobDetail; data: JobSessionData; onOpenSession: () => void }) {
    const { session, events, live } = data;
    const cost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId: job.id } }), staleTime: 60_000 });
    const meta = STATE_META[job.state] ?? { label: job.state, tone: 'plain' as const };
    const retries = Math.max(0, job.attempts - 1);
    const recorded = cost.data;
    const costText = recorded ? (recorded.priced && recorded.costUsd !== null ? money(recorded.costUsd) : 'unpriced') : '—';
    const action = nextActionOf(job, live, job.pullRequestUrl);
    const Icon = action.icon;
    const recent = deriveActivity(events).slice(0, 5);
    const took = job.durationMs !== null ? duration(job.durationMs) : job.startedAt && live ? `${duration(Date.now() - new Date(job.startedAt).getTime())} so far` : null;

    return (
        <section className="grid gap-3" aria-label="Command center">
            <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                <span className="text-sm text-muted-foreground">{took ?? 'Not started'}</span>
                <Badge variant="outline" className="ml-auto font-normal">{ROLE_LABEL[job.role] ?? job.role}</Badge>
            </div>

            <dl className="grid grid-cols-4 gap-1.5">
                <Metric label="Steps" value={session.turns.length} hint="Model turns in this run" />
                <Metric label="Tools" value={session.toolCount} hint={`${session.toolErrors} failed`} />
                <Metric label="Retries" value={retries} hint={`Attempt ${job.attempts} of ${job.maxAttempts}`} />
                <Metric label="Cost" value={costText} hint={recorded ? `${recorded.provider} ${recorded.model} · ${recorded.calls} calls` : 'No usage recorded yet'} />
            </dl>

            <div className="rounded-md border bg-card p-2.5">
                <p className="text-xs font-medium text-muted-foreground">Next action</p>
                <p className="mt-0.5 text-sm font-medium">{action.label}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{action.hint}</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                    {action.href ? (
                        <Button asChild size="sm"><a href={action.href} target="_blank" rel="noreferrer"><Icon />{action.label}<ExternalLinkIcon /></a></Button>
                    ) : (
                        <Button size="sm" onClick={onOpenSession}><Icon />{action.label}</Button>
                    )}
                    {job.state === 'WAITING_FOR_INPUT' ? <Badge variant="outline" className="self-center font-normal">Waiting on you</Badge> : null}
                </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
                {job.issueUrl ? <Button asChild size="xs" variant="outline"><a href={job.issueUrl} target="_blank" rel="noreferrer"><TicketIcon />Ticket<ExternalLinkIcon /></a></Button> : null}
                {job.pullRequestUrl ? <Button asChild size="xs" variant="outline"><a href={job.pullRequestUrl} target="_blank" rel="noreferrer"><GitPullRequestIcon />Pull request<ExternalLinkIcon /></a></Button> : null}
                <Button size="xs" variant="outline" onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/jobs/${job.id}`).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'))}><CopyIcon />Copy link</Button>
                {job.originConversationId ? <Button asChild size="xs" variant="outline"><Link to="/chat" search={{ c: job.originConversationId }}><SparklesIcon />Assistant</Link></Button> : null}
            </div>

            <div className="grid gap-1.5">
                <div className="flex items-center justify-between">
                    <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent activity</h3>
                    <span className="text-[11px] text-muted-foreground">{events.length} events</span>
                </div>
                {recent.length ? (
                    <ol className="grid gap-1.5">
                        {recent.map((entry) => (
                            <li key={entry.id} className="flex items-start gap-2 text-sm">
                                <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', entry.tone === 'ok' ? 'bg-success' : entry.tone === 'err' ? 'bg-destructive' : entry.tone === 'warn' ? 'bg-warning' : 'bg-info')} aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">{entry.title}</span>
                                    {entry.message ? <span className="block truncate text-xs text-muted-foreground">{entry.message}</span> : null}
                                </span>
                                <RelTime iso={entry.at} className="shrink-0 text-[11px] text-muted-foreground" />
                            </li>
                        ))}
                    </ol>
                ) : <p className="text-xs text-muted-foreground">Nothing recorded yet. The orchestrator and agent events will show up here.</p>}
            </div>

            {FAILURE_LABEL[job.failureKind ?? ''] && TERMINAL_STATES.includes(job.state) ? (
                <p className="flex items-center gap-1.5 text-xs text-destructive"><WrenchIcon className="size-3.5" />{FAILURE_LABEL[job.failureKind ?? '']}</p>
            ) : null}
            {recorded && !recorded.priced ? <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><CoinsIcon className="size-3.5" />No price is configured for {recorded.model}; the token usage is still recorded.</p> : null}
        </section>
    );
}
