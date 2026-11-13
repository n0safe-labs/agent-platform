import { useMemo, useState } from 'react';
import { ChevronDownIcon, FolderGit2Icon, GitBranchIcon, PlusIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { cn } from '@/lib/utils';
import { CardFrame, Chip } from './frame';
import { distinctProjects, limitRows, projectRow, projectUseText } from './git-view-models';
import { initial, platformKind, type PlatformKind } from './view-models';
import type { AssistantCard } from './types';

type ProjectsCard = Extract<AssistantCard, { type: 'projects' }>;
export type ProjectItem = ProjectsCard['items'][number];

const TINT: Record<PlatformKind, string> = {
    github: 'bg-foreground/10 text-foreground',
    gitlab: 'bg-warning/15 text-warning',
    gitea: 'bg-success/15 text-success',
    bitbucket: 'bg-info/15 text-info',
    other: 'bg-primary/10 text-primary',
};

/** The platform has no logo of ours here: a tinted tile with the project's initial, the platform in its tooltip. */
function PlatformMark({ platform, label }: { platform: string | null; label: string }) {
    return (
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg text-sm font-semibold', TINT[platformKind(platform)])} title={platform ?? undefined} aria-hidden="true">
            {initial(label)}
        </span>
    );
}

export function ProjectsCardView({ card, onUse }: { card: ProjectsCard; onUse?: ((item: ProjectItem) => void) | undefined }) {
    const [expanded, setExpanded] = useState(false);
    const items = useMemo(() => distinctProjects(card.items), [card.items]);
    const { shown, hidden } = limitRows(items, expanded);
    return (
        <CardFrame icon={<FolderGit2Icon />} title={card.query ? <>Projects matching “{card.query}”</> : 'Projects'} meta={<span>{items.length}</span>}>
            {items.length ? (
                <>
                    <ul className="divide-y">
                        {shown.map((item, index) => {
                            const row = projectRow(item);
                            return (
                                <li key={`${item.platform}-${item.label}-${index}`} className="flex items-center gap-3 px-3.5 py-2.5">
                                    <PlatformMark platform={row.platform} label={row.label} />
                                    <div className="min-w-0 flex-1">
                                        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                            <span className="truncate font-medium">{row.label}</span>
                                            {row.scope ? <Chip title="Scope">{row.scope}</Chip> : null}
                                            {row.repository ? <Chip title="Repository"><GitBranchIcon />{row.repository}</Chip> : null}
                                        </p>
                                        {row.note ? <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{row.note}</p> : null}
                                    </div>
                                    {onUse ? <Button type="button" size="xs" variant="outline" aria-label={`Use ${projectUseText(item)}`} onClick={() => onUse(item)}><PlusIcon />Use</Button> : null}
                                </li>
                            );
                        })}
                    </ul>
                    {hidden || expanded ? (
                        <div className="border-t px-2 py-1.5">
                            <Button type="button" size="xs" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
                                <ChevronDownIcon className={cn(expanded && 'rotate-180')} />
                                {expanded ? 'Show fewer' : `Show ${hidden} more`}
                            </Button>
                        </div>
                    ) : null}
                </>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No project matches.</p>
            )}
        </CardFrame>
    );
}
