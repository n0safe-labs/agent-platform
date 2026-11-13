import { GitCommitHorizontalIcon } from 'lucide-react';
import { CopyButton } from '@/components/session/copy-button';
import { relativeTime } from '@/lib/format';
import { CardFrame, Chip } from './frame';
import { firstLine, shortSha } from './git-view-models';
import { OutLink, PersonMark } from './parts';
import type { AssistantCard } from './types';

type CommitsCard = Extract<AssistantCard, { type: 'commits' }>;

export function CommitsCardView({ card }: { card: CommitsCard }) {
    return (
        <CardFrame icon={<GitCommitHorizontalIcon />} title={<>Commits of {card.repository}</>} meta={<>{card.ref ? <Chip>{card.ref}</Chip> : null}<span>{card.items.length}</span></>}>
            {card.items.length ? (
                <ul className="divide-y">
                    {card.items.map((commit) => (
                        <li key={commit.sha} className="flex items-center gap-2 px-3.5 py-2">
                            <div className="min-w-0 flex-1">
                                <p className="truncate font-medium" title={commit.message}>{firstLine(commit.message) || '(no message)'}</p>
                                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                    <PersonMark name={commit.author} className="size-4 text-[9px]" /><span>{commit.author}</span>
                                    <time dateTime={commit.date} title={commit.date}>{relativeTime(commit.date)}</time>
                                </p>
                            </div>
                            <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs" title={commit.sha}>{shortSha(commit.sha)}</code>
                            <CopyButton text={commit.sha} label="Copy the full commit hash" />
                            <OutLink url={commit.url} label="Open the commit on the code host" />
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No commit found.</p>
            )}
        </CardFrame>
    );
}
