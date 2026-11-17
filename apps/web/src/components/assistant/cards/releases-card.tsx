import { ScanSearchIcon, TagIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { useCardActions } from './context';
import { CardFrame, Chip } from './frame';
import { releaseReviewMessage, releaseTitle } from './git-view-models';
import { OutLink } from './parts';
import type { AssistantCard } from './types';

type ReleasesCard = Extract<AssistantCard, { type: 'releases' }>;

export function ReleasesCardView({ card }: { card: ReleasesCard }) {
    const { compose } = useCardActions();
    return (
        <CardFrame icon={<TagIcon />} title={<>Releases of {card.repository}</>} meta={<span>{card.items.length}</span>}>
            {card.items.length ? (
                <ul className="divide-y">
                    {card.items.map((release) => {
                        const title = releaseTitle(release);
                        return (
                            <li key={release.tag} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5">
                                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                    {title.name ? <span className="min-w-0 truncate font-medium">{title.name}</span> : null}
                                    <Chip className="font-mono text-foreground" title={`Release tag ${title.tag}`}><TagIcon />{title.tag}</Chip>
                                    {release.prerelease ? <StatusBadge tone="warn">Pre-release</StatusBadge> : null}
                                    <time className="text-xs text-muted-foreground" dateTime={release.date} title={release.date}>{relativeTime(release.date)}</time>
                                </div>
                                <OutLink url={release.url} label={`Open ${title.tag} on the code host`} />
                                <Button type="button" size="xs" variant="outline" onClick={() => compose(releaseReviewMessage(card.repository, title.tag))}><ScanSearchIcon />Review this release</Button>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No release found.</p>
            )}
        </CardFrame>
    );
}
