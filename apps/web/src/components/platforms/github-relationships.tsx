import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitForkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Field, Notice } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';

const truncate = (text: string, length = 38): string => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/** Compact read-only graph: parent above, sub-issues below, cross-references and links beside the item. */
function GraphPicture({ graph }: { graph: NonNullable<Awaited<ReturnType<typeof orpc.codeHost.relationshipGraph.call>>> }) {
    const others = graph.nodes.filter((node) => node.ref !== graph.item.ref);
    const height = Math.max(120, 46 + others.length * 38);
    const centerY = height / 2;
    const edgeOf = (ref: string) => graph.edges.find((edge) => (edge.from === graph.item.ref && edge.to === ref) || (edge.to === graph.item.ref && edge.from === ref));
    return (
        <svg viewBox={`0 0 560 ${height}`} className="w-full rounded-md border bg-muted/20" role="img" aria-label={`Relationships of ${graph.item.ref}`}>
            <g className="text-muted-foreground">
                {others.map((node, index) => {
                    const y = 26 + index * 38;
                    const edge = edgeOf(node.ref);
                    return (
                        <g key={node.ref}>
                            <line x1={132} y1={centerY} x2={356} y2={y} className="stroke-border" strokeWidth={1} />
                            <text x={180} y={(centerY + y) / 2 - 3} className="fill-muted-foreground text-[9px]">{edge?.label ?? edge?.relation ?? 'related'}</text>
                            <circle cx={360} cy={y} r={5} className={node.kind === 'pull_request' ? 'fill-amber-500' : 'fill-muted-foreground'} />
                            <text x={372} y={y + 3} className="fill-foreground text-[10px]">#{node.number ?? '?'} {truncate(node.title)}</text>
                        </g>
                    );
                })}
                <circle cx={120} cy={centerY} r={8} className={graph.item.kind === 'pull_request' ? 'fill-amber-500' : 'fill-primary'} />
                <text x={14} y={centerY + 4} className="fill-foreground text-[11px] font-medium">#{graph.item.number ?? '?'} {truncate(graph.item.title, 16)}</text>
            </g>
        </svg>
    );
}

/** Relationships of one issue or pull request: linked issues, cross-references and parent/sub-issues. No writes. */
export function GithubRelationships({ repository }: { repository: string }) {
    const [number, setNumber] = useState('');
    const [wanted, setWanted] = useState<number | null>(null);
    const query = useQuery({
        ...orpc.codeHost.relationshipGraph.queryOptions({ input: { platform: 'github', repositoryFullName: repository, number: wanted ?? 1 } }),
        enabled: Boolean(repository) && wanted !== null,
        staleTime: 30_000,
        retry: false,
    });
    const itemNumber = Number(number);
    const ready = Number.isInteger(itemNumber) && itemNumber > 0;
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitForkIcon className="size-3.5" />Relationships{query.data ? <DataSourceBadge source="measured" detail="Read from GitHub's sub-issue API and the item timeline, capped to one page each." /> : null}</h3>
            <div className="flex flex-wrap items-end gap-2">
                <Field label="Issue or PR number" htmlFor="relationships-number">
                    <Input id="relationships-number" className="w-32" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                </Field>
                <Button size="sm" disabled={!ready} onClick={() => setWanted(ready ? itemNumber : null)}><GitForkIcon />Show graph</Button>
            </div>
            {wanted === null ? <p className="text-sm text-muted-foreground">Type a number to see its parent, sub-issues, cross-references and links.</p> : query.isLoading ? <Skeleton className="h-32" /> : query.isError ? (
                <Notice tone="warn" title="Could not read the relationships">{query.error.message}</Notice>
            ) : !query.data ? (
                <p className="text-sm text-muted-foreground">This platform does not expose relationships.</p>
            ) : (
                <>
                    <GraphPicture graph={query.data} />
                    <div className="flex flex-wrap gap-1.5">
                        {query.data.edges.map((edge) => {
                            const other = query.data!.nodes.find((node) => node.ref === (edge.from === query.data!.item.ref ? edge.to : edge.from));
                            return other?.url ? (
                                <a key={`${edge.from}-${edge.to}-${edge.relation}`} href={other.url} target="_blank" rel="noreferrer" className="break-words text-xs underline underline-offset-4">
                                    <Badge variant="outline" className="me-1 font-normal">{edge.label ?? edge.relation}</Badge>#{other.number} {truncate(other.title, 30)}
                                </a>
                            ) : null;
                        })}
                    </div>
                    {query.data.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
                    {query.data.edges.filter((edge) => edge.relation === 'sub-issue').length >= 50 ? <p className="text-xs text-warning">The sub-issue list hit GitHub's 50-item page cap; this graph may be incomplete.</p> : null}
                    <p className="text-xs text-muted-foreground">Read-only: parent and sub-issues come from GitHub&apos;s sub-issue API, the rest from the item timeline. Caps: 50 sub-issues, 100 timeline events and the first 15 cross-references.</p>
                </>
            )}
        </section>
    );
}
