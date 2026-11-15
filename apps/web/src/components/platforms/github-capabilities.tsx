import { CheckIcon, ExternalLinkIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import type { HostStatus } from './types';

const FEATURE_LABEL: Record<string, string> = {
    projects: 'Projects (v2)',
    actions: 'Actions workflows',
    deployments: 'Deployments',
    security: 'Security alerts',
    discussions: 'Discussions',
    packages: 'Packages',
    members: 'Members and teams',
    'merge-queue': 'Merge queue',
    pages: 'Pages',
    releases: 'Releases',
    statuses: 'Commit statuses',
    rulesets: 'Branch protection',
};

const FEATURE_PERMISSIONS: Record<string, string[]> = {
    projects: ['organization_projects'],
    actions: ['actions'],
    deployments: ['deployments', 'environments'],
    security: ['security_events', 'vulnerability_alerts', 'dependabot_alerts', 'secret_scanning_alerts'],
    discussions: ['discussions'],
    packages: ['packages'],
    members: ['members'],
    'merge-queue': ['checks'],
    pages: ['pages'],
    releases: ['contents'],
    statuses: ['statuses'],
    rulesets: ['administration'],
};

const REQUIRED: Array<[string, string]> = [
    ['issues', 'Issues and comments'],
    ['pull_requests', 'Pull requests and reviews'],
    ['contents', 'Repository contents'],
    ['checks', 'Checks'],
];

/** What this GitHub App can actually do, and where to add the optional surfaces it was not created with. */
export function GithubCapabilities({ status }: { status: HostStatus }) {
    if (status.plugin.id !== 'github') return null;
    const permissions = status.appPermissions ?? null;
    const events = status.appEvents ?? null;
    const features = status.features ?? [];
    const missing = REQUIRED.filter(([key]) => !permissions?.[key]);
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheckIcon className="size-4" aria-hidden="true" />GitHub capabilities</CardTitle>
                <CardDescription>The App's real permissions and events, and the optional surfaces requested when it was created.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {permissions ? (
                    <div className="grid gap-2">
                        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Core access</p>
                        <ul className="grid gap-1.5 sm:grid-cols-2">
                            {REQUIRED.map(([key, label]) => {
                                const value = permissions[key];
                                return (
                                    <li key={key} className="flex items-center gap-2 text-sm">
                                        {value ? <CheckIcon className="size-3.5 text-success" aria-label="Granted" /> : <XIcon className="size-3.5 text-destructive" aria-label="Missing" />}
                                        <span className={value ? '' : 'text-destructive'}>{label}</span>
                                        {value ? <Badge variant="outline" className="ml-auto font-normal">{value}</Badge> : null}
                                    </li>
                                );
                            })}
                        </ul>
                        {missing.length ? <p className="text-xs text-destructive">GitHub still reports {missing.length} missing core permission{missing.length === 1 ? '' : 's'}. Update the App on GitHub, then re-install it on each organization.</p> : null}
                    </div>
                ) : (
                    <p className="text-sm text-muted-foreground">Permissions are not recorded for this App yet. Press <strong>Refresh</strong> on the bot card to read them from GitHub; nothing is guessed.</p>
                )}

                <div className="grid gap-2">
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Requested capability packs</p>
                    <p className="text-xs text-muted-foreground">A pack grants permissions and events. Whether a product surface (Actions, deployments, security alerts, discussions) is fully exposed depends on the tools enabled for the project.</p>
                    {features.length ? (
                        <ul className="grid gap-1.5 sm:grid-cols-2">
                            {features.map((feature) => {
                                const needed = FEATURE_PERMISSIONS[feature] ?? [];
                                const missingKeys = permissions ? needed.filter((key) => !permissions[key]) : needed;
                                const ready = Boolean(permissions) && missingKeys.length === 0;
                                return (
                                    <li key={feature} className="flex items-center gap-2 text-sm">
                                        {ready ? <CheckIcon className="size-3.5 text-success" aria-label="Granted" /> : <XIcon className="size-3.5 text-muted-foreground" aria-label="Not granted" />}
                                        <span className={ready ? '' : 'text-muted-foreground'}>{FEATURE_LABEL[feature] ?? feature}</span>
                                        {!ready && permissions ? <span className="ml-auto text-xs text-destructive">missing {missingKeys.join(', ')}</span> : null}
                                    </li>
                                );
                            })}
                        </ul>
                    ) : (
                        <p className="text-sm text-muted-foreground">Only the core surfaces were requested. Add capabilities by updating the App's permissions on GitHub and re-installing it; this dashboard cannot change an App's permissions.</p>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {status.appUrl ? <Button asChild size="sm" variant="outline"><a href={status.appUrl} target="_blank" rel="noreferrer">App settings <ExternalLinkIcon /></a></Button> : null}
                    {status.installUrl ? <Button asChild size="sm" variant="outline"><a href={status.installUrl}>Install on another organization <ExternalLinkIcon /></a></Button> : null}
                    {events ? <span className="text-xs text-muted-foreground">{events.length} event{events.length === 1 ? '' : 's'} subscribed</span> : null}
                </div>
                {events?.length ? <p className="text-xs break-words text-muted-foreground">{events.slice(0, 40).join(' · ')}{events.length > 40 ? ` · +${events.length - 40}` : ''}</p> : null}
            </CardContent>
        </Card>
    );
}
