import { useQuery } from '@tanstack/react-query';
import { estimateCost, formatCost, priceFor } from '@agent-platform/api-contracts';
import { ActivityIcon, CoinsIcon, FileDiffIcon, GitForkIcon, RepeatIcon, TimerIcon, UserCogIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { StatusBadge } from '@/components/app/kit';
import { ROLE_LABEL, stateMeta, TERMINAL_STATES, duration } from '@/lib/format';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';
import { changeTotals, type Session } from '@/lib/session';
import type { JobDetail } from './use-job-session';

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const toTone = (tone: string) => (tone === 'accent' ? 'info' : (tone as 'ok' | 'err' | 'warn' | 'info' | 'plain'));

/** Elapsed time of a job: ticking while it runs, the recorded span afterwards. */
export function elapsedMs(job: Pick<JobDetail, 'startedAt' | 'createdAt' | 'durationMs' | 'finishedAt' | 'state'>, now: number): number | null {
    if (job.durationMs !== null) return job.durationMs;
    const start = new Date(job.startedAt ?? job.createdAt).getTime();
    if (!TERMINAL_STATES.includes(job.state)) return Math.max(0, now - start);
    return job.finishedAt ? Math.max(0, new Date(job.finishedAt).getTime() - start) : null;
}

/** The estimated cost of a job's usage, from the operator's prices; null when there is no usage or no price for the model. */
export function useJobCost(job: Pick<JobDetail, 'agentModel'>, usage: Session['usage']): string | null {
    const pricing = useQuery({ ...orpc.agentJobs.pricing.queryOptions({ input: {} }), staleTime: 5 * 60_000 });
    const price = usage && pricing.data ? priceFor(pricing.data.prices, job.agentModel) : null;
    return usage && price ? formatCost(estimateCost(usage, price), pricing.data?.currency ?? 'USD') : null;
}

export const compactNumber = (value: number): string => compact.format(value);

function Chip({ icon, title, children, tone }: { icon: React.ReactNode; title?: string; children: React.ReactNode; tone?: 'err' }) {
    return (
        <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${tone === 'err' ? 'text-destructive' : ''}`} title={title}>
            <span className="text-muted-foreground [&_svg]:size-3.5" aria-hidden="true">{icon}</span>
            {children}
        </span>
    );
}

/** The whole job at a glance; sticks to the top of the session while the transcript scrolls. */
export function SummaryHeader({ job, session, live, now, childStats, className }: { job: JobDetail; session: Session; live: boolean; now: number; childStats?: { done: number; total: number }; className?: string }) {
    const meta = stateMeta(job);
    const usage = session.usage;
    // The prices are the operator's (AGENT_MODEL_PRICES); with none for this model there is simply no estimate.
    const cost = useJobCost(job, usage);
    const totals = changeTotals(session.changes);
    const took = elapsedMs(job, now);
    const repositories = [{ codePlatform: job.codePlugin, repository: job.repositoryFullName }, ...session.seeded.filter((entry) => entry.repository !== job.repositoryFullName)];
    return (
        <div className={cn('sticky top-0 z-10 grid gap-2 rounded-lg border bg-background/95 p-3 text-sm backdrop-blur supports-[backdrop-filter]:bg-background/80', className)}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
                {live ? <Badge variant="secondary" className="gap-1"><span className="size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-hidden="true" />Live</Badge> : null}
                <Chip icon={<TimerIcon />} title="Elapsed time">{took !== null ? duration(took) : '—'}</Chip>
                <span className="text-muted-foreground">{[job.agentProvider, job.agentModel].filter(Boolean).join(' · ') || 'Agent'}</span>
                <Chip icon={<UserCogIcon />}>{ROLE_LABEL[job.role] ?? job.role}</Chip>
                <Chip icon={<RepeatIcon />} title="Attempt">{job.attempts} of {job.maxAttempts}</Chip>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                {usage ? (
                    <Chip icon={<CoinsIcon />} title={`Prompt ${usage.promptTokens} · completion ${usage.completionTokens} · total ${usage.totalTokens} · ${usage.requests} model calls`}>
                        {compact.format(usage.totalTokens)} tokens{cost ? <span className="font-medium" title="Estimated from the prices your operator configured"> · ≈ {cost}</span> : null}
                        <span className="text-muted-foreground">({compact.format(usage.promptTokens)} in · {compact.format(usage.completionTokens)} out{usage.requests ? ` · ${usage.requests} call${usage.requests === 1 ? '' : 's'}` : ''})</span>
                    </Chip>
                ) : null}
                <Chip icon={<WrenchIcon />}>{session.toolCount} tool call{session.toolCount === 1 ? '' : 's'}{session.toolErrors ? <span className="text-destructive"> · {session.toolErrors} failed</span> : null}</Chip>
                {totals.files ? (
                    <Chip icon={<FileDiffIcon />}>
                        {totals.files} file{totals.files === 1 ? '' : 's'} <span className="text-success">+{totals.additions}</span> <span className="text-destructive">-{totals.deletions}</span>
                    </Chip>
                ) : null}
                {childStats?.total ? <Chip icon={<GitForkIcon />}>{childStats.done} of {childStats.total} sub-tasks done</Chip> : null}
                {live ? <Chip icon={<ActivityIcon />}>{session.turns.length} turn{session.turns.length === 1 ? '' : 's'}</Chip> : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {repositories.map((entry) => (
                    <Badge key={`${entry.codePlatform}:${entry.repository}`} variant="outline" className="max-w-full gap-1 font-normal">
                        <span className="text-muted-foreground">{entry.codePlatform}</span>
                        <span className="truncate">{entry.repository}</span>
                    </Badge>
                ))}
            </div>
        </div>
    );
}
