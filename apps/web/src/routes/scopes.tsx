import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { LayersIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, SwitchField, toast } from '@/components/app/kit';
import { Combobox } from '@/components/typed/combobox';
import { OverrideBadges, useDimensions, useDimensionValues, type ScopedSetting } from '@/components/scopes/shared';
import { ScopeEditor } from '@/components/scopes/scope-editor';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/scopes')({
    head: () => ({ meta: [{ title: 'Scoped settings · Agent Platform' }] }),
    component: ScopesPage,
});

/** One field of the tester: what the ticket has for a dimension, picked from what the platform knows (or typed). */
function ContextField({ platform, dimension, label, value, onChange }: { platform: string; dimension: string; label: string; value: string; onChange: (value: string) => void }) {
    const options = useDimensionValues(platform, dimension);
    return (
        <Field label={label}>
            <Combobox value={value} onChange={onChange} options={options} allowCustom clearLabel="None" placeholder="None" searchPlaceholder={`Search or type a ${label.toLowerCase()}`} aria-label={label} />
        </Field>
    );
}

/** "What would apply to this ticket?": describe a ticket in its platform's own terms and see which scopes would apply to it. */
function TryIt() {
    const dimensions = useDimensions();
    const [sourcePlugin, setSourcePlugin] = useState('');
    const [repository, setRepository] = useState('');
    const [context, setContext] = useState<Record<string, string>>({});
    const platform = dimensions.platforms.find((entry) => entry.id === sourcePlugin);
    // The work scope is its own field (the platform's "project"); everything else the platform declares is a field of the ticket.
    const project = context.project ?? '';
    const others = (platform?.dimensions ?? []).filter((entry) => entry.id !== 'project');
    const preview = useMutation(orpc.scopes.preview.mutationOptions({ onError: (error) => toast.error(error.message) }));
    const result = preview.data;
    const projectLabel = platform?.dimensions.find((entry) => entry.id === 'project')?.label ?? 'Project';
    return (
        <Card>
            <CardHeader>
                <CardTitle>Try it</CardTitle>
                <CardDescription>Describe a ticket the way its platform does and see which scopes would apply to it, and what they change.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <SelectField label="Platform" value={sourcePlugin} placeholder="Choose a platform" options={dimensions.platforms.map((entry) => ({ value: entry.id, label: entry.name }))} onChange={(next) => { setSourcePlugin(next); setContext({}); }} />
                    {platform ? <ContextField platform={sourcePlugin} dimension="project" label={projectLabel} value={project} onChange={(next) => setContext((current) => ({ ...current, project: next }))} /> : null}
                    {platform ? <ContextField platform="" dimension="repository" label="Code repository" value={repository} onChange={setRepository} /> : null}
                    {others.map((entry) => (
                        <ContextField key={entry.id} platform={sourcePlugin} dimension={entry.id} label={entry.label} value={context[entry.id] ?? ''} onChange={(next) => setContext((current) => ({ ...current, [entry.id]: next }))} />
                    ))}
                </div>
                <div>
                    <LoadingButton
                        variant="outline"
                        disabled={!sourcePlugin || !project.trim()}
                        loading={preview.isPending}
                        onClick={() =>
                            preview.mutate({
                                sourcePlugin,
                                project: project.trim(),
                                repository: repository.trim() || project.trim(),
                                context: Object.fromEntries(Object.entries(context).filter(([key, value]) => key !== 'project' && value.trim()).map(([key, value]) => [key, [value.trim()]])),
                            })
                        }
                    >
                        What applies?
                    </LoadingButton>
                </div>
                {result ? (
                    <div className="grid gap-2 rounded-md border p-3 text-sm" role="status">
                        {result.applied.length ? (
                            <>
                                <p className="flex flex-wrap items-center gap-1.5">Applies, general first: {result.applied.map((entry) => <Badge key={entry.id} variant="outline">{entry.name || dimensions.describe(null, entry.dimension).label}</Badge>)}</p>
                                <OverrideBadges value={result.overrides} />
                            </>
                        ) : (
                            <p className="text-muted-foreground">No scope applies: the project&apos;s own settings are used.</p>
                        )}
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}

function ScopesPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<ScopedSetting | 'new' | null>(null);
    const ready = mounted && isMember;
    const scopes = useQuery({ ...orpc.scopes.list.queryOptions({ input: {} }), enabled: ready });
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });
    const dimensions = useDimensions();

    const refresh = () => void invalidateRouters(queryClient, 'scopes');
    const onError = (error: Error) => toast.error(error.message);
    const update = useMutation(orpc.scopes.update.mutationOptions({ onSuccess: refresh, onError }));
    const remove = useMutation(orpc.scopes.remove.mutationOptions({ onSuccess: () => { toast.success('Settings deleted'); refresh(); }, onError }));

    const list = scopes.data?.scopes ?? [];
    const addButton = (label: string) => <Button onClick={() => setEditing('new')}><PlusIcon />{label}</Button>;

    return (
        <div>
            <PageHeader
                title="Scoped settings"
                description="Change how the agent works for one project, code repository, board or epic: its autonomy, instructions, what it may open, which paths it may touch. They are layered on the project's own settings when a job runs."
                actions={isAdmin ? addButton('Add settings') : undefined}
            />
            <div className="grid gap-6">
                <Card>
                    <CardHeader>
                        <CardTitle>Scopes</CardTitle>
                        {list.length ? <CardDescription>{list.length} {list.length === 1 ? 'scope' : 'scopes'}. Project, then repository, board, epic: the most specific wins.</CardDescription> : null}
                    </CardHeader>
                    <CardContent>
                        {!mounted || scopes.isLoading ? (
                            <ListSkeleton rows={2} />
                        ) : scopes.isError ? (
                            <Notice tone="err" title="Could not load the settings">{scopes.error.message} <Button size="sm" variant="outline" onClick={() => void scopes.refetch()}>Retry</Button></Notice>
                        ) : !list.length ? (
                            <EmptyState icon={<LayersIcon />} title="No scoped settings yet" action={isAdmin ? addButton('Add the first one') : undefined}>
                                Example: the epic PORTAL-12 runs fully autonomous with its own instructions, while the rest of the portal project stays interactive.
                            </EmptyState>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Name</TableHead>
                                        <TableHead>Applies to</TableHead>
                                        <TableHead>Changes</TableHead>
                                        <TableHead>On</TableHead>
                                        <TableHead className="w-0"><span className="sr-only">Actions</span></TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {list.map((setting) => (
                                        <TableRow key={setting.id} className={cn(!setting.enabled && 'opacity-60')}>
                                            <TableCell className="font-medium">{setting.name || 'Untitled'}</TableCell>
                                            <TableCell>
                                                {(() => {
                                                    const words = dimensions.describe(setting.sourcePlugin, setting.dimension);
                                                    return (
                                                        <>
                                                            <Badge variant="outline">{words.label}</Badge>{' '}
                                                            <span className="font-medium">{setting.pattern}</span>
                                                            <div className="mt-1 text-xs text-muted-foreground">{words.platform}</div>
                                                        </>
                                                    );
                                                })()}
                                            </TableCell>
                                            <TableCell className="min-w-48 whitespace-normal"><OverrideBadges value={setting.overrides} /></TableCell>
                                            <TableCell>
                                                <SwitchField
                                                    checked={setting.enabled}
                                                    disabled={!isAdmin || update.isPending}
                                                    title={`Enabled: ${setting.name || setting.pattern}`}
                                                    onChange={(enabled) => update.mutate({ id: setting.id, name: setting.name || undefined, enabled, position: setting.position, dimension: setting.dimension, sourcePlugin: setting.sourcePlugin, pattern: setting.pattern, overrides: setting.overrides })}
                                                />
                                            </TableCell>
                                            <TableCell>
                                                {isAdmin ? (
                                                    <DropdownMenu>
                                                        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Actions"><MoreHorizontalIcon /></Button></DropdownMenuTrigger>
                                                        <DropdownMenuContent align="end">
                                                            <DropdownMenuItem onSelect={() => setEditing(setting)}><PencilIcon />Edit</DropdownMenuItem>
                                                            <ConfirmDialog
                                                                title={`Delete “${setting.name || setting.pattern}”?`}
                                                                description="Matching work goes back to the project's own settings from the next job on."
                                                                confirmLabel="Delete"
                                                                destructive
                                                                onConfirm={() => remove.mutate({ id: setting.id })}
                                                            >
                                                                <DropdownMenuItem variant="destructive" onSelect={(event) => event.preventDefault()}><Trash2Icon />Delete</DropdownMenuItem>
                                                            </ConfirmDialog>
                                                        </DropdownMenuContent>
                                                    </DropdownMenu>
                                                ) : null}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </CardContent>
                </Card>
                {ready ? <TryIt /> : null}
            </div>
            {editing ? <ScopeEditor setting={editing === 'new' ? null : editing} platforms={platforms.data?.platforms ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> : null}
        </div>
    );
}
