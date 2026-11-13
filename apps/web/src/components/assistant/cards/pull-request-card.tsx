import { useState } from 'react';
import { ChevronDownIcon, GitPullRequestIcon, UserCheckIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { CardFrame, Chip } from './frame';
import { branchPath, checksMeta, diffShare, filesChanged, limitLabels, mergeableMeta } from './git-view-models';
import { ChecksDot, OutLink, PersonMark } from './parts';
import { PrActions, PrStateBadge } from './pull-requests-card';
import { excerpt } from './view-models';
import type { AssistantCard } from './types';

type PullRequestCard = Extract<AssistantCard, { type: 'pull_request' }>;

export function PullRequestCardView({ card }: { card: PullRequestCard }) {
    const [open, setOpen] = useState(false);
    const { item } = card;
    const share = diffShare(card.additions, card.deletions);
    const files = filesChanged(card.changedFiles);
    const merge = mergeableMeta(card.mergeable);
    const checks = checksMeta(item.checks);
    const labels = limitLabels(item.labels, 6);
    const body = excerpt(card.body, 320);
    return (
        <CardFrame icon={<GitPullRequestIcon />} title={<>{card.repository}#{item.number}</>} meta={<OutLink url={item.url} label="Open on the code host" />}>
            <div className="grid gap-3 px-3.5 py-3">
                <div className="grid gap-1.5">
                    <p className="text-base leading-snug font-semibold break-words">{item.title}</p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <PrStateBadge state={item.state} draft={item.draft} />
                        <StatusBadge tone={merge.tone}>{merge.label}</StatusBadge>
                        {checks ? <span className="inline-flex items-center gap-1.5"><ChecksDot state={item.checks} />{checks.label}</span> : null}
                        <PersonMark name={item.author} className="size-5 text-[10px]" /><span>{item.author}</span>
                        <time dateTime={item.updatedAt} title={item.updatedAt}>updated {relativeTime(item.updatedAt)}</time>
                    </div>
                    <p className="font-mono text-xs text-muted-foreground">{branchPath(item.headRef, item.baseRef)}</p>
                </div>
                {share || files ? (
                    <div className="grid gap-1.5">
                        <div className="flex flex-wrap items-center gap-x-3 text-xs tabular-nums">
                            {share ? <><span className="font-medium text-success">+{share.add}</span><span className="font-medium text-destructive">−{share.del}</span></> : null}
                            {files ? <span className="text-muted-foreground">{files}</span> : null}
                        </div>
                        {share && share.add + share.del > 0 ? (
                            <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${share.add} additions, ${share.del} deletions`}>
                                <span className="bg-success" style={{ width: `${share.addPct}%` }} />
                                <span className="bg-destructive" style={{ width: `${share.delPct}%` }} />
                            </div>
                        ) : null}
                    </div>
                ) : null}
                {card.reviewers.length ? (
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><UserCheckIcon className="size-3.5" aria-hidden="true" />Reviewers{card.reviewers.map((name) => <Chip key={name}><PersonMark name={name} className="size-4 text-[9px]" />{name}</Chip>)}</p>
                ) : null}
                {labels.shown.length ? <p className="flex flex-wrap gap-1.5">{labels.shown.map((label) => <Chip key={label}>{label}</Chip>)}{labels.more ? <span className="text-xs text-muted-foreground">+{labels.more}</span> : null}</p> : null}
                {body.text ? (
                    <div className="grid gap-1">
                        <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{open ? card.body.trim() : body.text}</p>
                        {body.cut ? (
                            <Button type="button" size="xs" variant="ghost" className="justify-self-start" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                                <ChevronDownIcon className={cn(open && 'rotate-180')} />{open ? 'Show less' : 'Show more'}
                            </Button>
                        ) : null}
                    </div>
                ) : null}
                <PrActions repository={card.repository} number={item.number} />
            </div>
        </CardFrame>
    );
}
