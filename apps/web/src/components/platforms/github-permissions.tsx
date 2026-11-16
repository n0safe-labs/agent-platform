import { useQuery } from '@tanstack/react-query';
import { ShieldAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

const KEYS = ['contents', 'issues', 'pull_requests', 'actions', 'projects'] as const;

/** Effective App permission per repository: what GitHub grants, and what each missing grant blocks. Read-only. */
export function GithubPermissions({ repository }: { repository: string }) {
    const query = useQuery({
        ...orpc.codeHost.permissionMatrix.queryOptions({ input: { platform: 'github', ...(repository ? { repositoryFullName: repository } : {}) } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    if (!repository) return null;
    if (query.isLoading) return <Skeleton className="h-16 lg:col-span-2" />;
    if (query.isError) return <Notice tone="warn" title="Could not read the App permissions">{query.error.message}</Notice>;
    if (!query.data) return <p className="text-sm text-muted-foreground lg:col-span-2">This platform does not report its permissions.</p>;
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ShieldAlertIcon className="size-3.5" />Permission matrix</h3>
            {query.data.repositories.length ? (
                <ul className="grid gap-1.5">
                    {query.data.repositories.map((row) => (
                        <li key={row.repository} className="grid gap-1.5 rounded-md border px-2.5 py-1.5 text-sm">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.repository}</span>
                                {KEYS.map((key) => (
                                    <Badge key={key} variant={row.permissions[key] ? 'secondary' : 'destructive'} className="font-normal">
                                        {key}: {row.permissions[key] ?? 'none'}
                                    </Badge>
                                ))}
                            </div>
                            {row.missing.length ? (
                                <ul className="grid gap-0.5 text-xs text-muted-foreground">
                                    {row.missing.map((gap) => <li key={gap.permission}><span className="font-medium">{gap.permission}</span> missing: cannot {gap.effect}.</li>)}
                                </ul>
                            ) : <p className="text-xs text-muted-foreground">Everything this platform needs is granted.</p>}
                            {row.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
                        </li>
                    ))}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No repository visible for this App.</p>}
            {query.data.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
        </section>
    );
}
