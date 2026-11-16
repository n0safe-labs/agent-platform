import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SearchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { EmptyState, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/** One query across every connected platform, grouped by platform, with links back to each item. */
export function WorkSearch() {
    const [text, setText] = useState('');
    const [submitted, setSubmitted] = useState('');
    const results = useQuery({
        ...orpc.codeHost.search.queryOptions({ input: { query: submitted, limit: 5 } }),
        enabled: Boolean(submitted),
        staleTime: 30_000,
        retry: false,
    });
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><SearchIcon className="size-4" />Search work everywhere</CardTitle>
                <CardDescription>One query across GitHub, Jira, GitLab and Linear. Each platform searches only what the bot can see.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        setSubmitted(text.trim());
                    }}
                >
                    <div className="min-w-64 flex-1">
                        <Input aria-label="Search work items" value={text} onChange={(event) => setText(event.target.value)} placeholder="Search titles and descriptions…" />
                    </div>
                    <button type="submit" className="h-9 rounded-md border bg-background px-3 text-sm" disabled={!text.trim()}>Search</button>
                </form>
                {results.isLoading ? <Skeleton className="h-24" /> : results.isError ? (
                    <Notice tone="warn" title="Could not search">{results.error.message}</Notice>
                ) : !results.data ? null : results.data.groups.every((group) => !group.items.length && !group.error) ? (
                    <EmptyState title="Nothing found">No work item matched that query on the connected platforms.</EmptyState>
                ) : (
                    <div className="grid gap-3">
                        {results.data.groups.map((group) => (
                            <section key={group.platform} className="grid gap-1.5">
                                <h3 className="flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                                    {group.platformName}
                                    <Badge variant="secondary" className="font-normal">{group.items.length}</Badge>
                                </h3>
                                {group.error ? <Notice tone="warn" title={`${group.platformName} refused the search`}>{group.error}</Notice> : null}
                                <ul className="grid gap-1">
                                    {group.items.map((item) => (
                                        <li key={`${item.scope}-${item.number}`} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <Badge variant="outline" className="font-normal">{item.scope}#{item.number}</Badge>
                                            <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                            {item.state ? <span className="text-xs text-muted-foreground">{item.state}</span> : null}
                                            {item.updatedAt ? <span className="text-xs text-muted-foreground">{relativeTime(item.updatedAt)}</span> : null}
                                            <a href={item.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                        </li>
                                    ))}
                                </ul>
                                {group.notes.length ? <ul className="grid gap-0.5 text-xs text-muted-foreground">{group.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                            </section>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
