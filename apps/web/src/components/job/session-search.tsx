import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleHelpIcon, MessageSquareTextIcon, SearchIcon, TriangleAlertIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { EmptyState, Notice, SelectField } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { ROLE_LABEL, STATE_META, relativeTime } from '@/lib/format';
import { groupSessionHits, hitNav, sessionSearchUrl, type SessionSearchHit, type SessionSearchKind, type SessionSearchResult } from '@/lib/job-search';
import { cn } from '@/lib/utils';

const STATE_OPTIONS = Object.entries(STATE_META).map(([value, meta]) => ({ value, label: meta.label }));
const ROLE_OPTIONS = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));

const KIND_META: Record<SessionSearchKind, { label: string; icon: typeof SearchIcon; tone: string }> = {
    message: { label: 'Message', icon: MessageSquareTextIcon, tone: 'text-info' },
    tool: { label: 'Tool', icon: WrenchIcon, tone: 'text-muted-foreground' },
    error: { label: 'Error', icon: TriangleAlertIcon, tone: 'text-destructive' },
    question: { label: 'Question', icon: CircleHelpIcon, tone: 'text-warning' },
    event: { label: 'Event', icon: SearchIcon, tone: 'text-muted-foreground' },
};

const fetchSearch = async (url: string): Promise<SessionSearchResult> => {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Search failed (${response.status})`);
    }
    return (await response.json()) as SessionSearchResult;
};

/** One input over every job's events, grouped by job. Each hit opens the transcript at the event. */
export function SessionSearchDialog({ open, onOpenChange, repositories }: { open: boolean; onOpenChange: (open: boolean) => void; repositories: string[] }) {
    const [term, setTerm] = useState('');
    const [debounced, setDebounced] = useState('');
    const [repository, setRepository] = useState('');
    const [role, setRole] = useState('');
    const [state, setState] = useState('');

    useEffect(() => {
        const id = window.setTimeout(() => setDebounced(term.trim()), 250);
        return () => window.clearTimeout(id);
    }, [term]);

    const url = useMemo(() => sessionSearchUrl(apiBaseUrl, { query: debounced, repositoryFullName: repository || undefined, role: role || undefined, state: state || undefined, limit: 20 }), [debounced, repository, role, state]);
    const search = useQuery({ queryKey: ['job-session-search', url], queryFn: () => fetchSearch(url), enabled: open && debounced.length >= 2, staleTime: 15_000 });
    const groups = useMemo(() => groupSessionHits(search.data?.hits ?? [], 5), [search.data]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Search every session</DialogTitle>
                    <DialogDescription>Messages, tool calls and errors across jobs. Results are bounded to the newest 20 matches.</DialogDescription>
                </DialogHeader>

                <div className="grid gap-2">
                    <div className="relative">
                        <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input autoFocus value={term} onChange={(event) => setTerm(event.target.value)} placeholder="What was said, called or failed…" aria-label="Search job events" className="pl-8" />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <SelectField small className="w-52" value={repository} options={repositories.map((fullName) => ({ value: fullName, label: fullName }))} clearLabel="All repositories" onChange={setRepository} />
                        <SelectField small className="w-40" value={role} options={ROLE_OPTIONS} clearLabel="All roles" onChange={setRole} />
                        <SelectField small className="w-40" value={state} options={STATE_OPTIONS} clearLabel="All states" onChange={setState} />
                    </div>
                </div>

                {debounced.length < 2 ? (
                    <p className="text-sm text-muted-foreground">Type at least two characters.</p>
                ) : search.isLoading ? (
                    <div className="grid gap-2" aria-busy="true"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
                ) : search.isError ? (
                    <Notice tone="err" title="Search failed">
                        {search.error.message} <Button size="xs" variant="outline" onClick={() => void search.refetch()}>Retry</Button>
                    </Notice>
                ) : !groups.length ? (
                    <EmptyState icon={<SearchIcon />} title="Nothing matches">Try a shorter term, or clear a filter.</EmptyState>
                ) : (
                    <div className="grid gap-3">
                        {groups.map((group) => (
                            <section key={group.jobId} className="grid gap-1.5 rounded-lg border p-2" aria-label={`Matches in ${group.sourceRef}`}>
                                <div className="flex flex-wrap items-baseline gap-2">
                                    <Link to="/jobs/$jobId" params={{ jobId: group.jobId }} className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline" onClick={() => onOpenChange(false)}>
                                        {group.jobTitle ?? group.sourceRef}
                                    </Link>
                                    <span className="truncate text-xs text-muted-foreground">{group.sourceRef} · {group.repositoryFullName}</span>
                                    <Badge variant="secondary" className="ml-auto shrink-0 font-normal">{group.total} match{group.total === 1 ? '' : 'es'}</Badge>
                                </div>
                                <ul className="grid gap-0.5">
                                    {group.matches.map((hit) => <HitRow key={`${hit.jobId}:${hit.eventId}`} hit={hit} onOpen={() => onOpenChange(false)} />)}
                                </ul>
                                {group.total > group.matches.length ? <p className="text-[11px] text-muted-foreground">Showing {group.matches.length} of {group.total} in this job.</p> : null}
                            </section>
                        ))}
                        {search.data?.truncated ? <p className="text-xs text-muted-foreground">More matches exist; narrow the search or a filter.</p> : null}
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

function HitRow({ hit, onOpen }: { hit: SessionSearchHit; onOpen: () => void }) {
    const meta = KIND_META[hit.kind];
    const Icon = meta.icon;
    return (
        <li>
            <Link
                to="/jobs/$jobId"
                params={{ jobId: hit.jobId }}
                search={hitNav(hit)}
                onClick={onOpen}
                className="flex items-start gap-2 rounded-md px-1.5 py-1 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                title={hit.message}
            >
                <Icon className={cn('mt-0.5 size-3.5 shrink-0', meta.tone)} aria-label={meta.label} />
                <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 break-words">{hit.snippet || hit.type}</span>
                    <span className="text-[11px] text-muted-foreground">{meta.label} · {hit.type} · {relativeTime(hit.at)}</span>
                </span>
            </Link>
        </li>
    );
}
