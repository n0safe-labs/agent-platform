import { ExternalLinkIcon, GlobeIcon, ShieldCheckIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge } from '@/components/app/kit';
import { CardFrame } from './frame';
import { environmentStatus, isWebUrl, kindTone, shortUrl, testResult } from './view-models';
import type { AssistantCard } from './types';
import { cn } from '@/lib/utils';

type EnvironmentsCard = Extract<AssistantCard, { type: 'environments' }>;

const DOT = { ok: 'bg-success', err: 'bg-destructive', warn: 'bg-warning', info: 'bg-info', plain: 'bg-muted-foreground/50' } as const;

export function EnvironmentsCardView({ card }: { card: EnvironmentsCard }) {
    return (
        <CardFrame icon={<GlobeIcon />} title="Environments" meta={<span>{card.items.length}</span>}>
            {card.items.length ? (
                <div className="grid gap-3 p-3 sm:grid-cols-2">
                    {card.items.map((env) => {
                        const status = environmentStatus(env.status);
                        const result = testResult(env.lastResult);
                        const urls = env.urls.filter((link) => isWebUrl(link.url));
                        return (
                            <article key={env.name} className="grid content-start gap-2.5 rounded-lg border bg-background p-3">
                                <div className="flex items-center gap-2">
                                    <span className={cn('size-2 shrink-0 rounded-full', DOT[status.tone])} title={status.label} role="img" aria-label={`Status: ${status.label}`} />
                                    <h5 className="min-w-0 flex-1 truncate font-medium">{env.name}</h5>
                                    {env.protected ? (
                                        <span className="inline-flex items-center gap-1 rounded-md bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning" title="Protected: changes need approval">
                                            <ShieldCheckIcon className="size-3" aria-hidden="true" />Protected
                                        </span>
                                    ) : null}
                                    <StatusBadge tone={kindTone(env.kind)}>{env.kind}</StatusBadge>
                                </div>
                                {urls.length ? (
                                    <div className="flex flex-wrap gap-1.5">
                                        {urls.map((link) => (
                                            <Button key={link.url} asChild size="xs" variant="outline" className="max-w-full">
                                                <a href={link.url} target="_blank" rel="noreferrer noopener" title={link.url}>
                                                    <ExternalLinkIcon />
                                                    <span className="truncate">{link.label || shortUrl(link.url)}</span>
                                                </a>
                                            </Button>
                                        ))}
                                    </div>
                                ) : null}
                                {env.facts.length ? (
                                    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                                        {env.facts.map((fact, index) => (
                                            <div key={`${fact.key}-${index}`} className="contents">
                                                <dt className="text-muted-foreground">{fact.key}</dt>
                                                <dd className="min-w-0 break-words font-mono">{fact.value}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                ) : null}
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                    <span>Last test</span>
                                    {result ? <StatusBadge tone={result.tone} className="max-w-full truncate">{result.label}</StatusBadge> : <span>none yet</span>}
                                </div>
                            </article>
                        );
                    })}
                </div>
            ) : (
                <p className="px-3.5 py-3 text-muted-foreground">No environment is set up for this project.</p>
            )}
        </CardFrame>
    );
}
