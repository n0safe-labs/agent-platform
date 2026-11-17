import { FlaskConicalIcon, GitMergeIcon, GitPullRequestArrowIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, ScanSearchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { useCardActions } from './context';
import { CardFrame, Chip } from './frame';
import { branchPath, limitLabels, prStateMeta, reviewMessage, testMessage, type PrState } from './git-view-models';
import { ChecksDot, OutLink, PersonMark } from './parts';
import type { AssistantCard } from './types';

type PullRequestsCard = Extract<AssistantCard, { type: 'pull_requests' }>;
export type PullRequestItem = PullRequestsCard['items'][number];

const STATE_ICON: Record<PrState, typeof GitPullRequestIcon> = { open: GitPullRequestIcon, draft: GitPullRequestDraftIcon, merged: GitMergeIcon, closed: GitPullRequestClosedIcon };

export function PrStateBadge({ state, draft }: { state: string; draft: boolean }) {
    const meta = prStateMeta(state, draft);
    const Icon = STATE_ICON[meta.kind];
    return <StatusBadge tone={meta.tone} className="[&>span]:hidden"><Icon className="size-3" aria-hidden="true" />{meta.label}</StatusBadge>;
}

/** The two small actions of a pull request: they only write the message in the composer, the person sends it. */
export function PrActions({ repository, number }: { repository: string; number: number }) {
    const { compose } = useCardActions();
    return (
        <span className="flex shrink-0 items-center gap-1">
            <Button type="button" size="xs" variant="outline" onClick={() => compose(reviewMessage(repository, number))} aria-label={`Review ${repository}#${number}`}><ScanSearchIcon />Review</Button>
            <Button type="button" size="xs" variant="outline" onClick={() => compose(testMessage(repository, number))} aria-label={`Test ${repository}#${number}`}><FlaskConicalIcon />Test</Button>
        </span>
    );
}

function Row({ repository, item }: { repository: string; item: PullRequestItem }) {
    const labels = limitLabels(item.labels);
    return (
        <li className="grid gap-1.5 px-3.5 py-2.5">
            <div className="flex items-start gap-2">
                <span className="mt-0.5 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">#{item.number}</span>
                <p className="min-w-0 flex-1 font-medium break-words">{item.title}</p>
                <ChecksDot state={item.checks} />
                <OutLink url={item.url} label={`Open #${item.number} on the code host`} />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <PersonMark name={item.author} className="size-5 text-[10px]" />
                <span>{item.author}</span>
                <PrStateBadge state={item.state} draft={item.draft} />
                <span className="font-mono" title="Head → base">{branchPath(item.headRef, item.baseRef)}</span>
                <time dateTime={item.updatedAt} title={item.updatedAt}>{relativeTime(item.updatedAt)}</time>
                {labels.shown.map((label) => <Chip key={label}>{label}</Chip>)}
                {labels.more ? <span>+{labels.more}</span> : null}
            </div>
            <PrActions repository={repository} number={item.number} />
        </li>
    );
}

export function PullRequestsCardView({ card }: { card: PullRequestsCard }) {
    const stateLabel = card.state === 'all' ? 'All states' : prStateMeta(card.state, false).label;
    return (
        <CardFrame icon={<GitPullRequestArrowIcon />} title={<>Pull requests of {card.repository}</>} meta={<><span>{stateLabel}</span><span>{card.items.length}</span></>}>
            {card.items.length ? <ul className="divide-y">{card.items.map((item) => <Row key={item.number} repository={card.repository} item={item} />)}</ul> : <p className="px-3.5 py-3 text-muted-foreground">No pull request found{card.state === 'all' ? '' : ` in the ${stateLabel.toLowerCase()} state`}.</p>}
        </CardFrame>
    );
}
