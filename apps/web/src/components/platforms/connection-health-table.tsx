import { useMutation, useQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Link } from '@tanstack/react-router';
import { EllipsisIcon, RefreshCwIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { DataSourceBadge, countSource } from '@/components/app/data-source';
import { KeyValue, LoadingButton, StatusBadge, toast, type Tone } from '@/components/app/kit';
import { agentCapabilities, missingSettings } from '@/lib/integrations';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { connectionState, primaryLabel } from './connection-health';
import type { CheckResult, Platform, Plugin, Readiness } from './plugin-card';import type { HostStatus } from './types';

type PlatformHealth = InferContractRouterOutputs<AppContract>['codeHost']['health']['platforms'][number];

const FEATURE_LABEL: Record<string, string> = {
    projects: 'Projects',
    actions: 'Actions',
    deployments: 'Deployments',
    security: 'Security alerts',
    discussions: 'Discussions',
    packages: 'Packages',
    members: 'Members',
    'merge-queue': 'Merge queue',
    pages: 'Pages',
    releases: 'Releases',
    statuses: 'Commit statuses',
    rulesets: 'Rulesets',
};

const repoNoun = (status: HostStatus) => {
    const project = status.scopes.some((scope) => scope.kind === 'project');
    const repository = status.scopes.some((scope) => scope.kind === 'repository');
    return repository ? 'repositories' : project ? 'projects' : 'places';
};

interface View {
    platform: Platform;
    status: HostStatus | undefined;
    statusLoading: boolean;
    statusError: string | null;
    retryStatus: () => void;
    health: PlatformHealth | undefined;
    healthError: string | null;
    retryHealth: () => void;
}

function stateOf(view: View) {
    return connectionState({
        enabled: view.platform.enabled,
        configured: view.platform.configured,
        warnings: view.platform.warnings,
        statusError: view.statusError,
        healthError: view.healthError,
        auth: view.health?.auth,
        gapPermissions: view.health?.permissions.gaps.map((gap) => gap.permission) ?? [],
    });
}

function AccountCell({ view }: { view: View }) {
    const { platform } = view;
    if (!platform.enabled) return <span className="text-muted-foreground">—</span>;
    if (platform.bot) return <span className="break-all font-medium">{platform.bot.name}<span className="block text-xs font-normal text-muted-foreground">{platform.bot.handle}</span></span>;
    return <span className="text-muted-foreground">{platform.configured ? 'Not reported' : 'Not connected'}</span>;
}

function AccessCell({ view }: { view: View }) {
    const { platform, status, statusLoading, statusError, retryStatus, health } = view;
    if (!platform.enabled) return <span className="text-muted-foreground">—</span>;
    if (statusLoading) return <span className="text-xs text-muted-foreground">Reading…</span>;
    if (statusError) {
        return (
            <span className="grid gap-1 text-xs text-destructive">
                <span className="break-words">{statusError}</span>
                <Button size="sm" variant="ghost" className="h-7 w-fit px-2" onClick={retryStatus}>Retry</Button>
            </span>
        );
    }
    if (!status) return <span className="text-xs text-muted-foreground">Not reported</span>;
    const gaps = health?.permissions.gaps ?? [];
    return (
        <span className="grid gap-1 text-xs">
            <span>
                {status.scopes.length ? `${status.scopes.length} ${repoNoun(status)}` : 'None reported'}
                {status.scopes.length ? <span className="block text-muted-foreground">{status.scopes.slice(0, 2).map((scope) => scope.label).join(', ')}{status.scopes.length > 2 ? ` +${status.scopes.length - 2}` : ''}</span> : null}
            </span>
            {gaps.length ? (
                <span className="text-warning">Missing: {gaps.slice(0, 2).map((gap) => `${gap.permission} (${gap.effect})`).join(', ')}{gaps.length > 2 ? ` +${gaps.length - 2}` : ''}</span>
            ) : health ? (
                <span className="text-muted-foreground">No missing grant reported</span>
            ) : null}
        </span>
    );
}

function CapabilityCell({ view }: { view: View }) {
    const { platform, status } = view;
    const declared = agentCapabilities({ kind: 'platform', provides: platform.provides });
    const packs = status?.features ?? [];
    if (!declared.length && !packs.length) return <span className="text-xs text-muted-foreground">Not reported</span>;
    return (
        <span className="flex flex-wrap gap-1">
            {declared.map((capability) => <Badge key={capability.label} variant="secondary" className="font-normal">{capability.label}</Badge>)}
            {packs.map((pack) => <Badge key={pack} variant="outline" className="font-normal" title="Requested capability pack; whether it is granted is shown under Access.">{FEATURE_LABEL[pack] ?? pack}</Badge>)}
            {status && status.features == null ? <span className="basis-full text-xs text-muted-foreground">Optional packs: Not reported</span> : null}
        </span>
    );
}

function LastCallCell({ view }: { view: View }) {
    const { health, healthError } = view;
    return (
        <span className="grid gap-1 text-xs">
            <DataSourceBadge source="unreported" detail="The API reports inbound webhook deliveries, not outbound API calls." />
            {health?.webhook ? (
                <span className="text-muted-foreground">{health.webhook.event} · {relativeTime(health.webhook.receivedAt)}{health.webhook.outcome === 'rejected' ? ' · rejected' : ''}</span>
            ) : healthError ? (
                <span className="text-muted-foreground">Webhook not reported</span>
            ) : (
                <span className="text-muted-foreground">No webhook delivery recorded</span>
            )}
        </span>
    );
}

function RowActions({ view, canWrite, canSwitchOff, busyId, onConfigure, onEnable, onDisable, onRefresh, refreshing }: {
    view: View;
    canWrite: boolean;
    canSwitchOff: boolean;
    busyId?: string | undefined;
    onConfigure: (id: string) => void;
    onEnable: (id: string) => void;
    onDisable: (id: string) => void;
    onRefresh: (id: string) => void;
    refreshing: boolean;
}) {
    const { platform } = view;
    const busy = busyId === platform.id;
    const primary = platform.enabled ? (
        <Button size="sm" disabled={!canWrite || busy} onClick={() => onConfigure(platform.id)}>{primaryLabel(platform)}</Button>
    ) : (
        <LoadingButton size="sm" loading={busy} disabled={!canWrite} onClick={() => onEnable(platform.id)}>Connect</LoadingButton>
    );
    return (
        <span className="flex items-center justify-end gap-2">
            {primary}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-8" aria-label={`More actions for ${platform.name}`}><EllipsisIcon /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onConfigure(platform.id)}>View details</DropdownMenuItem>
                    {platform.enabled ? <DropdownMenuItem asChild><Link to="/bot" search={{ platform: platform.id } as never}>Open the bot page</Link></DropdownMenuItem> : null}
                    {platform.enabled ? (
                        <DropdownMenuItem disabled={!canWrite || refreshing} onSelect={() => onRefresh(platform.id)}>
                            <RefreshCwIcon />Re-read access
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    {platform.enabled ? (
                        <DropdownMenuItem disabled={!canWrite || !canSwitchOff} onSelect={() => onDisable(platform.id)}>Turn off</DropdownMenuItem>
                    ) : (
                        <DropdownMenuItem disabled={!canWrite} onSelect={() => onEnable(platform.id)}>Turn on</DropdownMenuItem>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
        </span>
    );
}

/**
 * One row per platform, the same on desktop (a table) and on a phone (stacked cards).
 * Every fact names where it came from; anything the API does not report says "Not reported".
 */
export function ConnectionHealthTable({ platforms, canWrite, canSwitchOff, selectedId, busyId, onSelect, onConfigure, onEnable, onDisable }: {
    platforms: Platform[];
    canWrite: boolean;
    canSwitchOff: boolean;
    selectedId?: string | undefined;
    busyId?: string | undefined;
    onSelect?: ((id: string) => void) | undefined;
    onConfigure: (id: string) => void;
    onEnable: (id: string) => void;
    onDisable: (id: string) => void;
}) {
    const queryClient = useQueryClient();
    const healthQuery = useQuery({ ...orpc.codeHost.health.queryOptions({ input: {} }), staleTime: 30_000 });
    const statusQueries = useQueries({
        queries: platforms.map((platform) => ({
            ...orpc.codeHost.status.queryOptions({ input: { platform: platform.id } }),
            enabled: platform.enabled,
            staleTime: 30_000,
            retry: false,
        })),
    });
    const refresh = useMutation(
        orpc.codeHost.refresh.mutationOptions({
            onSuccess: (result) => {
                toast.success(`Re-read ${result.repositories} ${result.repositories === 1 ? 'place' : 'places'} in ${result.installations} installation(s)`);
                void invalidateRouters(queryClient, 'codeHost');
                void healthQuery.refetch();
            },
            onError: (error: Error) => toast.error(error.message),
        }),
    );

    const healthById = new Map((healthQuery.data?.platforms ?? []).map((row) => [row.platform, row]));
    const healthError = healthQuery.isError ? healthQuery.error.message : null;
    const views: View[] = platforms.map((platform, index) => {
        const query = statusQueries[index];
        return {
            platform,
            status: query?.data,
            statusLoading: Boolean(query?.isLoading),
            statusError: query?.isError ? query.error.message : null,
            retryStatus: () => void query?.refetch(),
            health: healthById.get(platform.id),
            healthError,
            retryHealth: () => void healthQuery.refetch(),
        };
    });

    const actions = (view: View) => (
        <RowActions
            view={view}
            canWrite={canWrite}
            canSwitchOff={canSwitchOff}
            busyId={busyId}
            onConfigure={onConfigure}
            onEnable={onEnable}
            onDisable={onDisable}
            onRefresh={(id) => refresh.mutate({ platform: id })}
            refreshing={refresh.isPending}
        />
    );

    return (
        <>
            <div className="hidden overflow-x-auto rounded-lg border bg-card lg:block">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-4">Platform</TableHead>
                            <TableHead>Connection</TableHead>
                            <TableHead>Account</TableHead>
                            <TableHead>Scopes &amp; grants</TableHead>
                            <TableHead title="Declared by the plugin. Feature packs are requested at setup; Access shows whether the grants match.">Capabilities</TableHead>
                            <TableHead title="Outbound API calls are not reported by the API. The line below is the last inbound webhook delivery, when one exists.">Last successful call</TableHead>
                            <TableHead className="pr-4 text-right"><span className="sr-only">Actions</span></TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {views.map((view) => {
                            const state = stateOf(view);
                            return (
                                <TableRow key={view.platform.id} className={selectedId === view.platform.id ? 'bg-muted/40' : undefined}>
                                    <TableCell className="pl-4 align-top">
                                        {onSelect ? (
                                            <button type="button" onClick={() => onSelect(view.platform.id)} className="text-left font-medium hover:underline" aria-pressed={selectedId === view.platform.id}>{view.platform.name}</button>
                                        ) : (
                                            <span className="font-medium">{view.platform.name}</span>
                                        )}
                                        {view.platform.canSignIn ? <span className="block text-xs text-muted-foreground">Can sign people in</span> : null}
                                    </TableCell>
                                    <TableCell className="align-top">
                                        <span className="grid gap-1">
                                            <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                                            {view.healthError ? (
                                                <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                                                    Health: {view.healthError}
                                                    <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={view.retryHealth}>Retry</Button>
                                                </span>
                                            ) : state.detail ? <span className="text-xs break-words text-muted-foreground">{state.detail}</span> : null}
                                            {view.health?.recentErrors[0] ? <span className="text-xs text-destructive" title={view.health.recentErrors.map((error) => error.message).join(' ')}>{view.health.recentErrors[0].message}</span> : null}
                                        </span>
                                    </TableCell>
                                    <TableCell className="align-top"><AccountCell view={view} /></TableCell>
                                    <TableCell className="align-top"><AccessCell view={view} /></TableCell>
                                    <TableCell className="align-top"><CapabilityCell view={view} /></TableCell>
                                    <TableCell className="align-top"><LastCallCell view={view} /></TableCell>
                                    <TableCell className="pr-4 align-top">{actions(view)}</TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </div>

            <ul className="grid gap-3 lg:hidden">
                {views.map((view) => {
                    const state = stateOf(view);
                    return (
                        <li key={view.platform.id} className={`grid gap-3 rounded-lg border bg-card p-4 ${selectedId === view.platform.id ? 'border-primary ring-3 ring-primary/20' : ''}`}>
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <p className="font-medium">{view.platform.name}</p>
                                    {view.platform.canSignIn ? <p className="text-xs text-muted-foreground">Can sign people in</p> : null}
                                </div>
                                <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                            </div>
                            {view.healthError ? (
                                <p className="flex flex-wrap items-center gap-1 text-xs text-destructive">
                                    Health: {view.healthError}
                                    <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={view.retryHealth}>Retry</Button>
                                </p>
                            ) : state.detail ? <p className="text-xs text-muted-foreground">{state.detail}</p> : null}
                            {view.health?.recentErrors[0] ? <p className="text-xs text-destructive">{view.health.recentErrors[0].message}</p> : null}
                            <KeyValue
                                items={[
                                    ['Account', <AccountCell key="account" view={view} />],
                                    ['Scopes & grants', <AccessCell key="access" view={view} />],
                                    ['Capabilities', <CapabilityCell key="capabilities" view={view} />],
                                    ['Last call', <LastCallCell key="last-call" view={view} />],
                                ]}
                            />
                            <div className="flex justify-end">{actions(view)}</div>
                        </li>
                    );
                })}
            </ul>
        </>
    );
}

/** AI providers and harnesses: configured or not, how many models the provider reports, and why it is unavailable. */
export function ProviderHealthTable({ plugins, readinessById, checks, canWrite, onConfigure, onChecked }: {
    plugins: Plugin[];
    readinessById: Map<string, Readiness>;
    checks: Record<string, CheckResult>;
    canWrite: boolean;
    onConfigure: (id: string) => void;
    onChecked: (id: string, result: CheckResult) => void;
}) {
    const queryClient = useQueryClient();
    const providers = plugins.filter((plugin) => plugin.kind === 'agent-provider');
    const modelQueries = useQueries({
        queries: providers.map((plugin) => ({
            ...orpc.plugins.models.queryOptions({ input: { pluginId: plugin.id } }),
            enabled: plugin.enabled,
            staleTime: 300_000,
            retry: false,
        })),
    });
    const setEnabled = useMutation(
        orpc.plugins.setEnabled.mutationOptions({
            onSuccess: () => void invalidateRouters(queryClient, 'plugins'),
            onError: (error: Error) => toast.error(error.message),
        }),
    );
    const toggle = (id: string, enabled: boolean) => setEnabled.mutate({ pluginId: id, enabled });
    const pendingId = setEnabled.isPending ? setEnabled.variables?.pluginId : undefined;
    const test = useMutation(
        orpc.plugins.check.mutationOptions({
            onSuccess: (result, input) => {
                onChecked(input.pluginId, result);
                void invalidateRouters(queryClient, 'plugins');
            },
            onError: (error: Error) => toast.error(error.message),
        }),
    );

    const rows = plugins.map((plugin) => {
        const readiness = readinessById.get(plugin.id);
        const missing = missingSettings(plugin);
        const index = providers.findIndex((entry) => entry.id === plugin.id);
        const models = index >= 0 ? modelQueries[index] : undefined;
        const verdict = checks[plugin.id] ?? readiness;
        const state = !plugin.enabled
            ? { tone: 'plain' as Tone, label: 'Off' }
            : missing.length
              ? { tone: 'warn' as Tone, label: `Needs setup: ${missing.slice(0, 2).join(', ')}` }
              : verdict && !verdict.ready
                ? { tone: 'err' as Tone, label: 'Unavailable' }
                : verdict?.ready
                  ? { tone: 'ok' as Tone, label: plugin.kind === 'agent-provider' ? 'Ready' : 'Active' }
                  : { tone: 'info' as Tone, label: 'Not tested yet' };
        const count = models?.data && !models.data.error ? models.data.models.length : null;
        const modelsError = models?.data?.error ?? null;
        const reason = !plugin.enabled
            ? 'Off: nothing uses it'
            : missing.length
              ? `Missing: ${missing.join(', ')}`
              : verdict && !verdict.ready
                ? verdict.detail ?? 'Not ready'
                : plugin.kind === 'agent-provider' && modelsError
                  ? modelsError
                  : plugin.kind === 'harness'
                    ? verdict?.detail ?? 'Not a model provider'
                    : verdict?.detail ?? 'Not reported';
        const primary = !plugin.enabled ? (
            <LoadingButton size="sm" loading={pendingId === plugin.id} disabled={!canWrite} onClick={() => toggle(plugin.id, true)}>Enable</LoadingButton>
        ) : (
            <Button size="sm" disabled={!canWrite} onClick={() => onConfigure(plugin.id)}>Configure</Button>
        );
        const modelsCell = plugin.kind === 'harness' ? (
            <span className="text-xs text-muted-foreground">Not applicable</span>
        ) : !plugin.enabled ? (
            <span className="text-muted-foreground">—</span>
        ) : models?.isLoading ? (
            <span className="text-xs text-muted-foreground">Reading…</span>
        ) : models?.isError ? (
            <span className="grid gap-1 text-xs text-destructive"><span>{models.error?.message ?? 'Could not list models'}</span><Button size="sm" variant="ghost" className="h-6 w-fit px-1.5" onClick={() => void models.refetch()}>Retry</Button></span>
        ) : count === null ? (
            <span className="grid gap-1 text-xs">
                <DataSourceBadge source="unreported" />
                <span className="text-muted-foreground">Not reported</span>
            </span>
        ) : (
            <span className="grid gap-1 text-xs">
                <span className="flex items-center gap-1.5 font-medium">{count}<DataSourceBadge source={countSource(count)} /></span>
                <span className="text-muted-foreground">{count === 1 ? 'model' : 'models'}</span>
            </span>
        );
        return { plugin, state, reason, modelsCell, primary };
    });

    const overflow = (plugin: Plugin) => (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-8" aria-label={`More actions for ${plugin.name}`}><EllipsisIcon /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onConfigure(plugin.id)}>Settings</DropdownMenuItem>
                {plugin.kind === 'agent-provider' ? (
                    <DropdownMenuItem disabled={!plugin.enabled || !canWrite || test.isPending} onSelect={() => test.mutate({ pluginId: plugin.id })}>Test connection</DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!canWrite} onSelect={() => toggle(plugin.id, !plugin.enabled)}>{plugin.enabled ? 'Turn off' : 'Turn on'}</DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );

    return (
        <>
            <div className="hidden overflow-x-auto rounded-lg border bg-card lg:block">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-4">Provider</TableHead>
                            <TableHead>Connection</TableHead>
                            <TableHead>Models</TableHead>
                            <TableHead>Unavailable reason</TableHead>
                            <TableHead className="pr-4 text-right"><span className="sr-only">Actions</span></TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map(({ plugin, state, reason, modelsCell, primary }) => (
                            <TableRow key={plugin.id}>
                                <TableCell className="pl-4 align-top">
                                    <span className="font-medium">{plugin.name}</span>
                                    <span className="block text-xs text-muted-foreground">{plugin.kind === 'agent-provider' ? 'AI provider' : 'Harness'}{plugin.source === 'external' ? ' · external' : ''}</span>
                                </TableCell>
                                <TableCell className="align-top"><StatusBadge tone={state.tone}>{state.label}</StatusBadge></TableCell>
                                <TableCell className="align-top">{modelsCell}</TableCell>
                                <TableCell className="max-w-[28ch] align-top text-xs break-words text-muted-foreground">{reason}</TableCell>
                                <TableCell className="pr-4 align-top"><span className="flex items-center justify-end gap-2">{primary}{overflow(plugin)}</span></TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>

            <ul className="grid gap-3 lg:hidden">
                {rows.map(({ plugin, state, reason, modelsCell, primary }) => (
                    <li key={plugin.id} className="grid gap-3 rounded-lg border bg-card p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                                <p className="font-medium">{plugin.name}</p>
                                <p className="text-xs text-muted-foreground">{plugin.kind === 'agent-provider' ? 'AI provider' : 'Harness'}</p>
                            </div>
                            <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                        </div>
                        <KeyValue items={[['Models', modelsCell], ['Unavailable reason', reason]]} />
                        <div className="flex justify-end gap-2">{primary}{overflow(plugin)}</div>
                    </li>
                ))}
            </ul>
        </>
    );
}
