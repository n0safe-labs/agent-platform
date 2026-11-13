import { BookOpenIcon, ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { highlightTerms } from '@/lib/assistant';
import { SafeLink } from '../markdown';
import { CardFrame } from './frame';
import { isWebUrl } from './view-models';
import type { AssistantCard } from './types';

type KnowledgeCard = Extract<AssistantCard, { type: 'knowledge' }>;

export function Highlighted({ text, query }: { text: string; query: string }) {
    return (
        <>
            {highlightTerms(text, query).map((part, index) => (part.match ? <mark key={index} className="rounded-sm bg-warning/25 px-0.5 text-foreground">{part.text}</mark> : part.text))}
        </>
    );
}

export function KnowledgeCardView({ card }: { card: KnowledgeCard }) {
    return (
        <CardFrame icon={<BookOpenIcon />} title={card.query ? <>Knowledge for “{card.query}”</> : 'Knowledge'} meta={<span>{card.hits.length}</span>}>
            {card.hits.length ? (
                <ul className="divide-y">
                    {card.hits.map((hit, index) => (
                        <li key={`${hit.title}-${index}`} className="grid gap-1 px-3.5 py-2.5">
                            <div className="flex items-center gap-2">
                                <Badge variant="secondary" className="shrink-0 font-normal">{hit.source}</Badge>
                                {hit.url && (hit.url.startsWith('/') || isWebUrl(hit.url)) ? (
                                    <SafeLink href={hit.url} className="min-w-0 truncate font-medium">{hit.title}</SafeLink>
                                ) : (
                                    <span className="min-w-0 truncate font-medium">{hit.title}</span>
                                )}
                                {hit.url && isWebUrl(hit.url) ? <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                            </div>
                            <p className="line-clamp-3 text-[13px] leading-relaxed text-muted-foreground"><Highlighted text={hit.snippet} query={card.query} /></p>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">Nothing found in the knowledge base.</p>
            )}
        </CardFrame>
    );
}
