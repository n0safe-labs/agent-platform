import { useQuery } from '@tanstack/react-query';
import { ShieldAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { DataSourceBadge } from '@/components/app/data-source';
import { Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

const KEYS = ['contents', 'issues', 'pull_requests', 'actions', 'projects'] as const;

/**
 * What GitHub granted the App, which is account-wide. The rows repeat the same grant per repository so the reader can
 * see which repository is affected, not to suggest a per-repository setting exists. Read-only.
 */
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
    const suspended = query.data.repositories.filter((row) => row.notes.some((note) => /suspended/i.test(note))).map((row) => row.repository);
    const reported = query.data.repositories.some((row) => KEYS.some((key) => row.permissions[key] !== null && row.permissions[key] !== undefined));
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ShieldAlertIcon className="size-3.5" />Permission matrix<DataSourceBadge source={reported ? 'measured' : 'unreported'} detail="Read from the App installation's own grant. GitHub reports App permissions once per installation, not per repository." /></h3>
            <Notice tone="info" title="Grants are App-level, not per repository">
                GitHub grants a GitHub App its permissions once, for the whole installation. Every repository below inherits the same level: a row is not a per-repository setting, and this panel cannot enforce or vary a grant per repository. A missing grant blocks that ability on every visible repository at once.
            </Notice>
            {suspended.length ? (
                <Notice tone="warn" title="Installation suspended">
                    Nothing can be read or written on {suspended.join(', ')} until the installation's owner reinstalls it. The grants below describe what GitHub would allow after a reinstall, not what works now.
                </Notice>
            ) : null}
            {query.data.repositories.length ? (
                <ul className="grid gap-1.5">
                    {query.data.repositories.map((row) => {
                        const rowReported = KEYS.some((key) => row.permissions[key] !== null && row.permissions[key] !== undefined);
                        return (
                            <li key={row.repository} className="grid gap-1.5 rounded-md border px-2.5 py-1.5 text-sm">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="min-w-0 flex-1 break-all font-mono text-xs">{row.repository}</span>
                                    {KEYS.map((key) => (
                                        <Badge key={key} variant={row.permissions[key] ? 'secondary' : 'outline'} className="font-normal">
                                            {key}: {row.permissions[key] ?? (rowReported ? 'not granted' : 'not reported')}
                                        </Badge>
                                    ))}
                                </div>
                                {!rowReported ? (
                                    <p className="text-xs text-muted-foreground">GitHub did not report this installation's grants, so what is missing is unknown, not empty.</p>
                                ) : row.missing.length ? (
                                    <ul className="grid gap-0.5 text-xs text-muted-foreground">
                                        {row.missing.map((gap) => <li key={gap.permission}><span className="font-medium">{gap.permission}</span> missing: cannot {gap.effect}. Blocks every repository of this installation, not just this one.</li>)}
                                    </ul>
                                ) : <p className="text-xs text-muted-foreground">Everything this platform needs is granted, for every repository of this installation.</p>}
                                {row.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
                            </li>
                        );
                    })}
                </ul>
            ) : <p className="text-sm text-muted-foreground">No repository visible for this App.</p>}
            {query.data.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
        </section>
    );
}
