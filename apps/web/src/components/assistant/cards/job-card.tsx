import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BugIcon, ExternalLinkIcon, FlaskConicalIcon, GitPullRequestIcon, BriefcaseIcon, GitBranchIcon, MessageSquareIcon, UserCogIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { toTone } from '@/components/session/summary';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ROLE_LABEL, TERMINAL_STATES, relativeTime, stateMeta } from '@/lib/format';
import { Chip } from './frame';
import { useCardActions } from './context';
import { excerpt, intentMeta, type IntentKind } from './view-models';
import type { AssistantCard } from './types';
import { cn } from '@/lib/utils';

type JobCard = Extract<AssistantCard, { type: 'job' }>;
export type JobItem = JobCard['job'];

const INTENT_ICON: Record<IntentKind, typeof BugIcon> = { review: GitPullRequestIcon, test: FlaskConicalIcon, investigate: BugIcon, message: BriefcaseIcon };
const RIBBON: Record<string, string> = { info: 'bg-info', ok: 'bg-success', warn: 'bg-warning', plain: 'bg-muted-foreground/40', err: 'bg-destructive' };

/** The job as it is now: the card's snapshot until the live query answers, then the live state and summary. */
export function useLiveJob(job: JobItem) {
    const { isMember } = useAuth();
    const query = useQuery({
        ...orpc.agentJobs.get.queryOptions({ input: { jobId: job.id } }),
        enabled: isMember && Boolean(job.id),
        refetchInterval: (q) => {
            const state = q.state.data?.job.state;
            return state && TERMINAL_STATES.includes(state) ? false : 5000;
        },
    });
    const live = query.data?.job;
    const state = live?.state ?? job.state;
    return {
        state,
        waitingFor: live?.waitingFor ?? null,
        summary: live?.resultSummary ?? job.summary,
        createdAt: live?.createdAt ?? null,
        finished: TERMINAL_STATES.includes(state),
    };
}

export function JobStateBadge({ state, waitingFor }: { state: string; waitingFor?: 'answer' | 'access' | null }) {
    const meta = stateMeta({ state, waitingFor: waitingFor ?? null });
    return <StatusBadge tone={toTone(meta.tone)} pulse={Boolean(meta.live)}>{meta.label}</StatusBadge>;
}

export function JobCardView({ card }: { card: JobCard }) {
    const { job } = card;
    const live = useLiveJob(job);
    const intent = intentMeta(card.intent);
    const Icon = INTENT_ICON[intent.kind];
    const [more, setMore] = useState(false);
    const { askAboutJob } = useCardActions();
    const text = excerpt(live.summary, 260);
    return (
        <article className="relative overflow-hidden rounded-xl border bg-card text-sm shadow-xs">
            <span className={cn('absolute inset-y-0 left-0 w-1', RIBBON[intent.tone])} aria-hidden="true" />
            <div className="grid gap-2.5 py-3 pr-3.5 pl-4.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase [&_svg]:size-3.5">
                        <Icon aria-hidden="true" />{intent.label}
                    </span>
                    <span className="ml-auto"><JobStateBadge state={live.state} waitingFor={live.waitingFor} /></span>
                </div>
                <h5 className="text-[15px] leading-snug font-medium break-words">{job.title}</h5>
                <div className="flex flex-wrap items-center gap-1.5">
                    <Chip><UserCogIcon />{ROLE_LABEL[job.role] ?? job.role}</Chip>
                    {job.repository ? <Chip title="Repository"><GitBranchIcon />{job.repository}</Chip> : null}
                    {live.createdAt ? <span className="text-xs text-muted-foreground" title={live.createdAt}>{relativeTime(live.createdAt)}</span> : null}
                </div>
                {text.text ? (
                    <div className="rounded-lg bg-muted/40 px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
                        <p className="break-words whitespace-pre-line">{more ? (live.summary ?? '').trim() : text.text}</p>
                        {text.cut ? <button type="button" className="mt-1 text-xs font-medium text-primary underline-offset-4 hover:underline" onClick={() => setMore((value) => !value)}>{more ? 'Show less' : 'Read more'}</button> : null}
                    </div>
                ) : null}
                <div>
                    <Button asChild size="sm"><Link to="/jobs/$jobId" params={{ jobId: job.id }}><ExternalLinkIcon />Open job</Link></Button>
                    {askAboutJob ? (
                        <Button type="button" size="sm" variant="outline" className="ml-2" onClick={() => askAboutJob({ id: job.id, title: job.title })}>
                            <MessageSquareIcon />Ask about this job
                        </Button>
                    ) : null}
                </div>
            </div>
        </article>
    );
}
