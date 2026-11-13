import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ActivityIcon, PuzzleIcon, ShieldAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CheckboxGroup, EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, StatusBadge, SwitchField, toast } from '@/components/app/kit';
import { useProjectSuggestions } from '@/components/typed/suggestions';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import { PERMISSION_TITLE, ROLE_CHOICES, barHeights, callsLabel, featureLabel, permissionText, toggled, type ExtensionPermission } from '@/lib/extensions';

export const Route = createFileRoute('/extensions')({
    head: () => ({ meta: [{ title: 'Extensions · Agent Platform' }] }),
    component: ExtensionsPage,
});

type Outputs = InferContractRouterOutputs<AppContract>;
type Extension = Outputs['extensions']['overview']['extensions'][number];

function ExtensionsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth(mounted);
    const ready = mounted && isMember;
    const overview = useQuery({ ...orpc.extensions.overview.queryOptions({ input: {} }), enabled: ready });
    const extensions = overview.data?.extensions ?? [];

    return (
        <div className="grid gap-6">
            <PageHeader title="Extensions" description="Plugins that give agents more tools, add pages to this dashboard, or listen to what happens. Each one only gets the permissions you grant." />
            <Notice tone="warn" title="Extensions run inside the controller, with its privileges">
                <span className="flex items-start gap-2"><ShieldAlertIcon className="mt-0.5 size-4 shrink-0" /><span>An extension is code. Once on, it runs in the same process as the platform and can reach what the platform can reach. Only turn on extensions you trust, and grant only the permissions each one needs.</span></span>
            </Notice>
            {!ready || overview.isLoading ? (
                <ListSkeleton rows={3} />
            ) : overview.isError ? (
                <Notice tone="err" title="Could not load the extensions">
                    {overview.error.message}
                </Notice>
            ) : !extensions.length ? (
                <EmptyState icon={<PuzzleIcon />} title="No extensions installed">
                    Extensions are plugins of the kind “extension”. Add one under <Link to="/plugins" className="underline underline-offset-4">Integrations</Link>.
                </EmptyState>
            ) : (
                <div className="grid gap-4">
                    {extensions.map((extension) => <ExtensionCard key={extension.id} extension={extension} isAdmin={isAdmin} />)}
                </div>
            )}
            <FeatureUsage ready={ready} />
        </div>
    );
}

function ExtensionCard({ extension, isAdmin }: { extension: Extension; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const refresh = () => void invalidateRouters(queryClient, 'extensions', 'plugins');
    const fail = (error: Error) => toast.error(error.message);
    const setEnabled = useMutation(orpc.plugins.setEnabled.mutationOptions({ onSuccess: refresh, onError: fail }));
    const grant = useMutation(orpc.extensions.grant.mutationOptions({ onSuccess: refresh, onError: fail }));
    const setAccess = useMutation(orpc.extensions.setAccess.mutationOptions({ onSuccess: refresh, onError: fail }));
    const { access } = extension;
    const saveTools = (disabledTools: string[]) => setAccess.mutate({ id: extension.id, roles: access.roles, projects: access.projects, allProjects: access.allProjects, disabledTools });

    return (
        <Card id={`extension-${extension.id}`} className={extension.enabled ? 'scroll-mt-20' : 'scroll-mt-20 opacity-90'}>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    {extension.name}
                    <Badge variant="outline">v{extension.version}</Badge>
                    {!extension.enabled ? <StatusBadge tone="plain">Off</StatusBadge> : extension.ready ? <StatusBadge tone="ok">Ready</StatusBadge> : <StatusBadge tone="warn">Not ready</StatusBadge>}
                </CardTitle>
                <CardDescription>{extension.description}</CardDescription>
                <CardAction>
                    <SwitchField checked={extension.enabled} disabled={!isAdmin || setEnabled.isPending} label="Enabled" onChange={(enabled) => setEnabled.mutate({ pluginId: extension.id, enabled })} />
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-6">
                {extension.detail ? <Notice tone={extension.ready ? 'info' : 'warn'} title={extension.ready ? 'Status' : 'Not ready'}>{extension.detail}</Notice> : null}
                <p className="text-sm text-muted-foreground">
                    Settings such as keys and addresses are on the <Link to="/plugins" hash={`plugin-${extension.id}`} className="underline underline-offset-4">Integrations</Link> page.
                </p>

                <section className="grid gap-3">
                    <h3 className="text-sm font-semibold tracking-tight">Permissions</h3>
                    {!extension.requested.length ? (
                        <p className="text-sm text-muted-foreground">This extension asks for no permissions.</p>
                    ) : (
                        <ul className="grid gap-3 rounded-md border p-3">
                            {extension.requested.map((permission) => (
                                <li key={permission}>
                                    <SwitchField
                                        checked={extension.granted.includes(permission)}
                                        disabled={!isAdmin || grant.isPending}
                                        title={`${PERMISSION_TITLE[permission]} permission for ${extension.name}`}
                                        label={permissionText(permission, extension.network)}
                                        hint={extension.granted.includes(permission) ? 'Granted' : 'Not granted: it does nothing with this until you do.'}
                                        onChange={(on) => grant.mutate({ id: extension.id, permissions: toggled<ExtensionPermission>(extension.granted, permission, on) })}
                                    />
                                </li>
                            ))}
                        </ul>
                    )}
                </section>

                {extension.tools.length ? (
                    <section className="grid gap-3">
                        <h3 className="text-sm font-semibold tracking-tight">Tools</h3>
                        {!extension.granted.includes('tools') ? <p className="text-xs text-muted-foreground">Agents cannot use these until the tools permission is granted.</p> : null}
                        <ul className="grid divide-y rounded-md border">
                            {extension.tools.map((tool) => {
                                const off = access.disabledTools.includes(tool.name);
                                return (
                                    <li key={tool.name} className="flex flex-wrap items-center gap-3 p-3">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <code className="text-sm font-medium">{tool.name}</code>
                                                <Badge variant={tool.readOnly ? 'secondary' : 'outline'}>{tool.readOnly ? 'Read-only' : 'Can change things'}</Badge>
                                            </div>
                                            <p className="text-sm text-muted-foreground">{tool.description}</p>
                                        </div>
                                        <SwitchField checked={!off} disabled={!isAdmin || setAccess.isPending} title={`Allow ${tool.name}`} onChange={(on) => saveTools(toggled(access.disabledTools, tool.name, !on))} />
                                    </li>
                                );
                            })}
                        </ul>
                        <AccessEditor extension={extension} isAdmin={isAdmin} saving={setAccess.isPending} onSave={(next) => setAccess.mutate({ id: extension.id, ...next, disabledTools: access.disabledTools }, { onSuccess: () => toast.success('Access saved') })} />
                    </section>
                ) : null}

                {extension.panels.length ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-semibold tracking-tight">Pages</h3>
                        <ul className="flex flex-wrap gap-2">
                            {extension.panels.map((panel) => <li key={panel.id}><Badge variant="secondary">{panel.title} · {panel.placement === 'nav' ? 'in the menu' : 'on jobs'}</Badge></li>)}
                        </ul>
                    </section>
                ) : null}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    <ActivityIcon className="size-4" />
                    <span className={extension.errors7d > 0 ? 'text-warning' : undefined}>{callsLabel(extension.calls7d, extension.errors7d)}</span>
                    <span>Last call: {relativeTime(extension.lastCallAt)}</span>
                </div>
            </CardContent>
        </Card>
    );
}

/** Which roles and projects may use an extension's tools. Nobody until set. */
function AccessEditor({ extension, isAdmin, saving, onSave }: { extension: Extension; isAdmin: boolean; saving: boolean; onSave: (next: { roles: string[]; projects: string[]; allProjects: boolean }) => void }) {
    const known = useProjectSuggestions();
    const [roles, setRoles] = useState(extension.access.roles);
    const [projects, setProjects] = useState(extension.access.projects);
    const [allProjects, setAllProjects] = useState(extension.access.allProjects);
    const saved = JSON.stringify(extension.access);
    // Take the saved values again when they change elsewhere.
    useEffect(() => {
        setRoles(extension.access.roles);
        setProjects(extension.access.projects);
        setAllProjects(extension.access.allProjects);
    }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
    const options = [...new Set([...known, ...projects])].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value }));
    const dirty = JSON.stringify([roles, projects, allProjects]) !== JSON.stringify([extension.access.roles, extension.access.projects, extension.access.allProjects]);
    const nobody = !roles.length || (!allProjects && !projects.length);

    return (
        <div className="grid gap-4 rounded-md border bg-muted/30 p-3">
            <div>
                <p className="text-sm font-medium">Who may use these tools</p>
                <p className="text-xs text-muted-foreground">Agents working for these roles, on these projects.</p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
                <Field label="Roles">
                    <CheckboxGroup options={ROLE_CHOICES} value={roles} onChange={isAdmin ? setRoles : () => undefined} />
                </Field>
                <div className="grid content-start gap-3">
                    <SwitchField checked={allProjects} disabled={!isAdmin} onChange={setAllProjects} label="All projects" hint="Including projects added later." />
                    {!allProjects ? (
                        <Field label="Projects">
                            <CheckboxGroup options={options} value={projects} onChange={isAdmin ? setProjects : () => undefined} empty="No projects found yet." />
                        </Field>
                    ) : null}
                </div>
            </div>
            {nobody ? <p className="text-xs text-warning">As it stands, nobody can use these tools: pick at least one role and either all projects or some.</p> : null}
            {isAdmin ? (
                <div>
                    <LoadingButton size="sm" disabled={!dirty} loading={saving} onClick={() => onSave({ roles, projects: allProjects ? [] : projects, allProjects })}>Save access</LoadingButton>
                </div>
            ) : null}
        </div>
    );
}

function FeatureUsage({ ready }: { ready: boolean }) {
    const usage = useQuery({ ...orpc.extensions.usage.queryOptions({ input: {} }), enabled: ready });
    const features = usage.data?.features ?? [];
    return (
        <section className="grid gap-3">
            <div className="space-y-1">
                <h2 className="text-lg font-semibold tracking-tight">Feature usage</h2>
                <p className="max-w-3xl text-sm text-muted-foreground">How often agents used each feature, so you can see what is worth keeping.</p>
            </div>
            {!ready || usage.isLoading ? (
                <ListSkeleton rows={3} />
            ) : usage.isError ? (
                <Notice tone="err" title="Could not load the usage">{usage.error.message}</Notice>
            ) : (
                <>
                    <Card>
                        <CardHeader>
                            <CardTitle className="text-base">All feature uses, last {usage.data?.days.length ?? 0} days</CardTitle>
                        </CardHeader>
                        <CardContent><DaysChart days={usage.data?.days ?? []} /></CardContent>
                    </Card>
                    {!features.length ? (
                        <p className="text-sm text-muted-foreground">No feature has been used yet.</p>
                    ) : (
                        <Card>
                            <CardContent className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Feature</TableHead>
                                            <TableHead className="text-right">7 days</TableHead>
                                            <TableHead className="text-right">30 days</TableHead>
                                            <TableHead className="text-right">Jobs (30 d)</TableHead>
                                            <TableHead>Last used</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {features.map((feature) => (
                                            <TableRow key={feature.feature}>
                                                <TableCell className="font-medium">{featureLabel(feature.feature)}</TableCell>
                                                <TableCell className="text-right tabular-nums">{feature.uses7d}</TableCell>
                                                <TableCell className="text-right tabular-nums">{feature.uses30d}</TableCell>
                                                <TableCell className="text-right tabular-nums">{feature.jobs30d}</TableCell>
                                                <TableCell className="text-muted-foreground">{relativeTime(feature.lastUsedAt)}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </CardContent>
                        </Card>
                    )}
                </>
            )}
        </section>
    );
}

/** One bar per day, the busiest day full height. Plain SVG: no chart library. */
function DaysChart({ days }: { days: Array<{ day: string; total: number }> }) {
    if (!days.length) return <p className="text-sm text-muted-foreground">No data yet.</p>;
    const heights = barHeights(days.map((entry) => entry.total));
    const width = 10;
    const gap = 3;
    const height = 64;
    const total = days.reduce((sum, entry) => sum + entry.total, 0);
    return (
        <figure className="grid gap-2">
            <svg role="img" aria-label={`${total} uses over ${days.length} days`} viewBox={`0 0 ${days.length * (width + gap) - gap} ${height}`} preserveAspectRatio="none" className="h-16 w-full text-primary">
                {days.map((entry, index) => {
                    const barHeight = Math.max(entry.total > 0 ? 2 : 1, (heights[index] ?? 0) * height);
                    return (
                        <rect key={entry.day} x={index * (width + gap)} y={height - barHeight} width={width} height={barHeight} rx={1.5} fill="currentColor" opacity={entry.total > 0 ? 0.9 : 0.2}>
                            <title>{`${entry.day}: ${entry.total}`}</title>
                        </rect>
                    );
                })}
            </svg>
            <figcaption className="flex justify-between text-xs text-muted-foreground"><span>{days[0]?.day}</span><span>{days[days.length - 1]?.day}</span></figcaption>
        </figure>
    );
}
