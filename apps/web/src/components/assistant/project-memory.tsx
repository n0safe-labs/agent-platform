import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BrainIcon, PinIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { orpc } from '@/lib/api';
import { scopeName } from '@/lib/assistant';

/**
 * What the platform remembers about the conversation's project: the same notes an agent is given on a run. Read-only here;
 * curating them belongs to the Activity page. Renders nothing when the conversation has no project or nothing is remembered.
 */
export function ProjectMemory({ scope }: { scope: string | null }) {
    const memories = useQuery({
        ...orpc.orchestrator.memories.queryOptions({ input: scope ? { scope } : {} }),
        enabled: Boolean(scope),
        staleTime: 60_000,
    });
    const list = memories.data?.memories ?? [];
    if (!scope || !list.length) return null;
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button size="sm" variant="outline" className="shrink-0 gap-1.5" aria-label={`What is remembered about ${scopeName(scope)}: ${list.length} notes`}>
                    <BrainIcon className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{list.length} memor{list.length === 1 ? 'y' : 'ies'}</span>
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] gap-2 p-3">
                <div className="grid gap-0.5">
                    <p className="flex items-center gap-1.5 text-sm font-medium"><BrainIcon className="size-3.5" aria-hidden="true" />Remembered about {scopeName(scope)}</p>
                    <p className="text-xs text-muted-foreground">Given to agents working on this project.</p>
                </div>
                <ul className="grid max-h-64 gap-1.5 overflow-y-auto scrollbar-thin">
                    {list.slice(0, 30).map((memory) => (
                        <li key={memory.id} className="rounded-md border bg-card px-2.5 py-2 text-sm">
                            <p className="flex items-start gap-1.5 font-medium">
                                {memory.pinned ? <PinIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-label="Pinned" /> : null}
                                <span className="min-w-0 flex-1 break-words">{memory.title}</span>
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{memory.kind}</span>
                            </p>
                            <p className="mt-0.5 line-clamp-3 text-xs text-muted-foreground">{memory.body}</p>
                        </li>
                    ))}
                </ul>
                <Button asChild size="sm" variant="ghost" className="justify-self-start">
                    <Link to="/orchestrator">Manage memories</Link>
                </Button>
            </PopoverContent>
        </Popover>
    );
}
