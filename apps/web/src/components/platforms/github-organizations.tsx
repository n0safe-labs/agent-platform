import { Link } from '@tanstack/react-router';
import { Building2Icon, ExternalLinkIcon, UserIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, UserAvatar } from '@/components/app/kit';
import type { HostStatus } from './types';

/** Installations grouped by organization/user, with how much of each one the bot can reach. */
export function GithubOrganizations({ status }: { status: HostStatus }) {
    if (status.plugin.id !== 'github') return null;
    const organizations = status.installations.filter((installation) => installation.accountType === 'Organization');
    const accounts = status.installations.filter((installation) => installation.accountType !== 'Organization');
    const reposOf = (installationId: number) => status.repositories.filter((repository) => repository.installationId === installationId);
    const groups = [
        { id: 'org', title: 'Organizations', icon: <Building2Icon className="size-4" aria-hidden="true" />, entries: organizations },
        { id: 'account', title: 'User accounts', icon: <UserIcon className="size-4" aria-hidden="true" />, entries: accounts },
    ].filter((group) => group.entries.length);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Organizations and accounts</CardTitle>
                <CardDescription>Where this App is installed. An installation on an organization covers the repositories its owners selected; install it on more organizations without recreating the bot.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {!groups.length ? (
                    <EmptyState icon={<Building2Icon />} title="Not installed on an organization yet">Install the App on an organization and pick its repositories; they appear here automatically.</EmptyState>
                ) : (
                    groups.map((group) => (
                        <section key={group.id} className="grid gap-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">{group.icon}{group.title}</h3>
                            <ul className="grid gap-2 sm:grid-cols-2">
                                {group.entries.map((installation) => {
                                    const repos = reposOf(installation.id);
                                    return (
                                        <li key={installation.id} className="rounded-lg border bg-card p-3">
                                            <div className="flex items-center gap-2.5">
                                                <UserAvatar name={installation.accountLogin} src={`https://github.com/${installation.accountLogin}.png?size=48`} className="size-8" />
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate font-medium">{installation.accountLogin}</p>
                                                    <p className="text-xs text-muted-foreground">{repos.length} repositor{repos.length === 1 ? 'y' : 'ies'} · {installation.repositorySelection === 'all' ? 'all' : 'selected'} access</p>
                                                </div>
                                                {installation.suspended ? <Badge variant="destructive" className="font-normal">Suspended</Badge> : <Badge variant="outline" className="font-normal">Active</Badge>}
                                            </div>
                                            <div className="mt-2 flex flex-wrap gap-1">
                                                {repos.slice(0, 4).map((repository) => <Badge key={repository.fullName} variant="secondary" className="max-w-full font-normal"><span className="truncate">{repository.fullName.split('/')[1] ?? repository.fullName}</span></Badge>)}
                                                {repos.length > 4 ? <Badge variant="outline" className="font-normal">+{repos.length - 4}</Badge> : null}
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    ))
                )}
                <div className="flex flex-wrap gap-2">
                    {status.installUrl ? <Button asChild size="sm" variant="outline"><a href={status.installUrl}>Install on another organization <ExternalLinkIcon /></a></Button> : null}
                    <Button asChild size="sm" variant="ghost"><Link to="/scopes">Organization defaults</Link></Button>
                </div>
            </CardContent>
        </Card>
    );
}
