import { Link } from '@tanstack/react-router';
import { DownloadIcon, ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CopyField, EmptyState, LoadingButton, Notice, StatusBadge, UserAvatar } from '@/components/app/kit';
import type { HostStatus } from './types';

type Bot = NonNullable<HostStatus['bot']>;

/** Who the bot is, and the buttons that act on its connection. */
export function BotCard({ status, bot, canWrite, refreshing, onRefresh, onRotate }: { status: HostStatus; bot: Bot; canWrite: boolean; refreshing: boolean; onRefresh: () => void; onRotate: () => void }) {
    const name = status.plugin.name;
    return (
        <Card>
            <CardContent className="flex flex-wrap items-center gap-4">
                <UserAvatar src={bot.avatarUrl} name={bot.name} className="size-14 rounded-lg" />
                <div className="min-w-0 flex-1 basis-64">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-semibold tracking-tight">{bot.name}</h2>
                        <Badge>{bot.handle}</Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {name} {status.canCreateBot ? 'app' : 'account'}
                        {bot.ownerLogin ? <> owned by <strong className="text-foreground">{bot.ownerLogin}</strong></> : null}
                        {status.provides.length ? <> · {status.provides.map((entry) => (entry === 'work-source' ? 'source of work' : 'hosts code')).join(' and ')}</> : null}
                        {status.appUrl ? <> · <a className="underline underline-offset-4" href={status.appUrl} target="_blank" rel="noreferrer">View on {name}</a></> : null}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {status.installUrl ? (
                        <Button asChild variant={status.installed ? 'outline' : 'default'}>
                            <a href={status.installUrl}>{status.installed ? 'Manage access' : `Install on ${name}`}</a>
                        </Button>
                    ) : null}
                    {status.appSettingsUrl ? <Button asChild variant="outline"><a href={status.appSettingsUrl} target="_blank" rel="noreferrer">App settings</a></Button> : null}
                    {status.rotate && canWrite ? <Button variant="outline" onClick={onRotate}>Replace credentials</Button> : null}
                    <LoadingButton variant="ghost" title="Updates arrive automatically; this re-reads everything once" loading={refreshing} disabled={!canWrite} onClick={onRefresh}>Refresh</LoadingButton>
                </div>
            </CardContent>
        </Card>
    );
}

/** Setup-URL hint (apps created by an older version) and the "not installed yet" warning. */
export function InstallNotices({ status }: { status: HostStatus }) {
    const name = status.plugin.name;
    return (
        <>
            {status.setupUrl ? (
                <Notice tone="info" title={`Landed on ${name} after installing instead of coming back here?`}>
                    <span className="block">
                        Apps created by an older version have no setup URL. Paste this into the App's <em>Setup URL</em> setting
                        {status.appUrl ? <> (<a className="underline" href={status.appUrl} target="_blank" rel="noreferrer">open the App</a>)</> : null}, and tick <em>Redirect on update</em>.
                    </span>
                    <CopyField className="mt-2" value={status.setupUrl} />
                </Notice>
            ) : null}
            {!status.installed && status.installUrl ? (
                <Notice tone="warn" title="Not installed anywhere yet">
                    The bot can only see repositories you install it on. Click <strong>Install on {name}</strong> and pick repositories: you come straight back here and they show up on their own.
                </Notice>
            ) : null}
        </>
    );
}

/** The three ways to hand work to the bot. */
export function HowTo({ status, bot }: { status: HostStatus; bot: Bot }) {
    const assign = bot.assignee
        ? <>Assign work to <strong>{bot.assignee.login}</strong> and the bot picks it up.</>
        : status.canLinkAssignee
          ? 'Link a real account below; assigning work to it hands it to the bot.'
          : 'Assignment is not available on this platform; tag it or label it instead.';
    const items = [
        { title: 'Tag it', body: 'Mention the bot in a new issue, a comment, or a pull request comment.', copy: bot.handle },
        { title: 'Label it', body: `Apply this label to hand an item over.${status.plugin.id === 'github' ? ' It is created for you in every enabled repository.' : ''}`, copy: bot.triggerLabel, note: <><code>{bot.triageLabel}</code> asks for triage only (no code changes).</> },
        { title: 'Assign it', body: assign, copy: bot.assignee?.login },
    ];
    return (
        <section className="grid gap-3">
            <h2 className="text-sm font-medium">How to work with {bot.name}</h2>
            <div className="grid gap-3 md:grid-cols-3">
                {items.map((item, index) => (
                    <Card key={item.title} size="sm">
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2">
                                <span className="flex size-5 items-center justify-center rounded-full bg-muted text-xs">{index + 1}</span>
                                {item.title}
                            </CardTitle>
                            <CardDescription>{item.body}</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-2">
                            {item.copy ? <CopyField value={item.copy} /> : null}
                            {item.note ? <p className="text-xs text-muted-foreground">{item.note}</p> : null}
                        </CardContent>
                    </Card>
                ))}
            </div>
        </section>
    );
}

const MAX_SCOPES = 12;

/** What the bot can see (repositories, projects), plus, for platforms with an app model, where it is installed. */
export function AccessCards({ status }: { status: HostStatus }) {
    const name = status.plugin.name;
    const { scopes, installations } = status;
    const repositoryCount = status.repositories.length;
    // A connect-only platform (GitLab, Jira) has no installations: do not show an empty table for it.
    const showInstallations = status.canCreateBot || installations.length > 0;
    return (
        <>
            {scopes.length ? (
                <Card>
                    <CardHeader>
                        <CardTitle>Where it can work</CardTitle>
                        <CardDescription>{scopes.length} {scopes.length === 1 ? 'place' : 'places'} the bot can see on {name}</CardDescription>
                    </CardHeader>
                    <CardContent className="overflow-x-auto px-0">
                        <Table>
                            <TableHeader><TableRow><TableHead className="pl-6">Name</TableHead><TableHead className="pr-6">Kind</TableHead></TableRow></TableHeader>
                            <TableBody>
                                {scopes.slice(0, MAX_SCOPES).map((scope) => (
                                    <TableRow key={scope.id}>
                                        <TableCell className="pl-6">
                                            {scope.url ? <a className="inline-flex items-center gap-1 underline-offset-4 hover:underline" href={scope.url} target="_blank" rel="noreferrer">{scope.label}<ExternalLinkIcon className="size-3" /></a> : scope.label}
                                        </TableCell>
                                        <TableCell className="pr-6">{scope.kind === 'project' ? 'Project' : scope.private ? 'Private repository' : 'Repository'}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </CardContent>
                    <CardFooter className="flex-wrap gap-x-3 text-sm">
                        {scopes.length > MAX_SCOPES ? <span className="text-muted-foreground">and {scopes.length - MAX_SCOPES} more.</span> : null}
                        <Link to="/repositories" className="underline-offset-4 hover:underline">Choose where it works and where the code lives →</Link>
                    </CardFooter>
                </Card>
            ) : null}

            {showInstallations ? (
                <Card>
                    <CardHeader>
                        <CardTitle>Where it is installed</CardTitle>
                        <CardDescription>{repositoryCount ? `${repositoryCount} accessible ${repositoryCount === 1 ? 'repository' : 'repositories'}` : `What ${name} gave this bot access to`}</CardDescription>
                    </CardHeader>
                    <CardContent className="px-0">
                        {installations.length ? (
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader><TableRow><TableHead className="pl-6">Account</TableHead><TableHead>Type</TableHead><TableHead>Access</TableHead><TableHead className="pr-6">Status</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {installations.map((installation) => (
                                            <TableRow key={installation.id}>
                                                <TableCell className="pl-6">
                                                    <div className="flex items-center gap-2.5">
                                                        <UserAvatar className="size-6" name={installation.accountLogin} src={status.plugin.id === 'github' ? `https://github.com/${installation.accountLogin}.png?size=48` : null} />
                                                        <span className="font-medium">{installation.accountLogin}</span>
                                                    </div>
                                                </TableCell>
                                                <TableCell>{installation.accountType ?? '—'}</TableCell>
                                                <TableCell>{installation.repositorySelection === 'all' ? 'All repositories' : installation.repositorySelection === 'selected' ? 'Selected repositories' : '—'}</TableCell>
                                                <TableCell className="pr-6">{installation.suspended ? <StatusBadge tone="warn">Suspended</StatusBadge> : <StatusBadge tone="ok">Active</StatusBadge>}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        ) : (
                            <div className="px-6"><EmptyState icon={<DownloadIcon />} title="No installations yet">Install the bot on your account or organization.</EmptyState></div>
                        )}
                    </CardContent>
                </Card>
            ) : null}
        </>
    );
}
