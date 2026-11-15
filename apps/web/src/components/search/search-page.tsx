import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import { BriefcaseIcon, FileTextIcon, SearchIcon, WorkflowIcon } from 'lucide-react';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, ListSkeleton, PageHeader } from '@/components/app/kit';
import { PageError } from '@/components/app/states';
import { rememberSearch } from '@/components/app/recent-searches';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

type Outputs = InferContractRouterOutputs<AppContract>;
type SearchData = Outputs['insights']['search'];
type GroupKey = 'jobs' | 'workflows' | 'notes';

const GROUPS: Array<{ key: GroupKey; label: string; icon: ReactNode }> = [
    { key: 'jobs', label: 'Jobs', icon: <BriefcaseIcon /> },
    { key: 'workflows', label: 'Workflows', icon: <WorkflowIcon /> },
    { key: 'notes', label: 'Knowledge notes', icon: <FileTextIcon /> },
];

/** One input, three grouped lists, and arrow keys that move through the flat result order. */
export function SearchPage({ initialQuery = '' }: { initialQuery?: string }) {
    const navigate = useNavigate();
    const [term, setTerm] = useState(initialQuery);
    const [debounced, setDebounced] = useState(initialQuery.trim());
    const [active, setActive] = useState(0);
    const itemRefs = useRef<Array<HTMLAnchorElement | null>>([]);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        const id = window.setTimeout(() => setDebounced(term.trim()), 250);
        return () => window.clearTimeout(id);
    }, [term]);

    // A palette link can change ?q= without remounting this route.
    useEffect(() => {
        if (initialQuery) setTerm(initialQuery);
    }, [initialQuery]);

    const search = useQuery({
        ...orpc.insights.search.queryOptions({ input: { query: debounced, limit: 8 } }),
        enabled: debounced.length >= 2,
    });
    const data = search.data as SearchData | undefined;

    const rows = useMemo(
        () =>
            GROUPS.flatMap((group) =>
                (data?.groups[group.key].items ?? []).map((hit) => ({ ...hit, group: group.key })),
            ),
        [data],
    );

    useEffect(() => setActive(0), [debounced, data]);
    useEffect(() => itemRefs.current[active]?.scrollIntoView({ block: 'nearest' }), [active]);

    const open = (link: string) => {
        rememberSearch(term);
        void navigate({ to: link } as never);
    };

    const onKeyDown = (event: React.KeyboardEvent) => {
        if (!rows.length) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((index) => (index + 1) % rows.length);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((index) => (index - 1 + rows.length) % rows.length);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            const hit = rows[active];
            if (hit) open(hit.link);
        }
    };

    const ready = debounced.length >= 2;
    return (
        <div className="grid gap-6">
            <PageHeader title="Search" description="Jobs, workflow definitions and knowledge notes in one pass. Type at least two characters." />

            <form role="search" className="relative max-w-2xl" onSubmit={(event) => { event.preventDefault(); const hit = rows[active]; if (hit) open(hit.link); }}>
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                    ref={inputRef}
                    autoFocus
                    value={term}
                    onChange={(event) => setTerm(event.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder="Search jobs, workflows and notes…"
                    aria-label="Search everything"
                    aria-controls="search-results"
                    aria-activedescendant={rows.length ? `search-hit-${active}` : undefined}
                    className="h-11 pl-9"
                    maxLength={120}
                />
            </form>

            {!ready ? (
                <EmptyState icon={<SearchIcon />} title="Search across the platform">
                    Find a job by its title or repository, a workflow by name, or a knowledge note by its words.
                </EmptyState>
            ) : search.isLoading ? (
                <ListSkeleton rows={4} />
            ) : search.isError ? (
                <PageError title="Search is unavailable" error={search.error} onRetry={() => void search.refetch()} />
            ) : !rows.length ? (
                <EmptyState icon={<SearchIcon />} title={`Nothing matches “${debounced}”`}>
                    Try fewer words, a repository name, or a workflow key.
                </EmptyState>
            ) : (
                <div id="search-results" role="listbox" aria-label="Search results" className="grid gap-6">
                    {GROUPS.map((group) => {
                        const result = data?.groups[group.key];
                        if (!result?.items.length) return null;
                        return (
                            <section key={group.key} className="grid gap-2" aria-label={group.label}>
                                <div className="flex items-center gap-2">
                                    <h2 className="text-sm font-medium">{group.label}</h2>
                                    <Badge variant="secondary">{result.total}</Badge>
                                </div>
                                <ul className="grid gap-1">
                                    {result.items.map((hit) => {
                                        const index = rows.findIndex((row) => row.group === group.key && row.id === hit.id);
                                        const selected = index === active;
                                        return (
                                            <li key={`${group.key}:${hit.id}`}>
                                                <Link
                                                    ref={(element) => { itemRefs.current[index] = element; }}
                                                    id={`search-hit-${index}`}
                                                    role="option"
                                                    aria-selected={selected}
                                                    to={hit.link as never}
                                                    onClick={() => rememberSearch(term)}
                                                    onMouseEnter={() => setActive(index)}
                                                    className={cn('flex gap-3 rounded-md border p-3 transition-colors hover:bg-accent', selected && 'border-primary bg-accent')}
                                                >
                                                    <span className="mt-0.5 text-muted-foreground">{group.icon}</span>
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate font-medium">{hit.title}</span>
                                                        <span className="block truncate text-sm text-muted-foreground">{hit.snippet || 'No preview.'}</span>
                                                    </span>
                                                    <span className="shrink-0 text-xs text-muted-foreground">{hit.updatedAt ? relativeTime(hit.updatedAt) : ''}</span>
                                                </Link>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
