import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BrainIcon, FolderGit2Icon, InboxIcon, MoreHorizontalIcon, PlusIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { EmptyState, ListSkeleton, Notice, PageHeader, SelectField, StatusBadge, SwitchField, toast } from '@/components/app/kit';
import { OverlaysTab } from '@/components/project-policies';
import { ProjectActions } from '@/components/projects/action-menu';
import { ProjectHealthCell } from '@/components/projects/health-cell';
import { ProjectEditor } from '@/components/projects/editor';
import { LearnRepository } from '@/components/projects/learn-repository';
import { ProjectDetail } from '@/components/projects/project-detail';
import { keyOf, type Config, type Target } from '@/components/projects/types';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ROLE_LABEL } from '@/lib/format';

interface Search {
    /** `<platform>:<scope>` of the project shown; absent means the list. */
    project?: string;
}

const projectKeyOf = (platform: string, id: string) => `${platform}:${id}`;

export const Route = createFileRoute('/repositories')({
    head: () => ({ meta: [{ title: 'Projects · Agent Platform' }] }),
    validateSearch: (search: Record<string, unknown>): Search => ({
        project: typeof search.project === 'string' && search.project ? search.project : undefined,
    }),
    component: ProjectsPage,
});

type Outputs = InferContractRouterOutputs<AppContract>;
type Scope = Outputs['codeHost']['scopes']['scopes'][number];

function ProjectsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const { project: selectedKey } = Route.useSearch();
    const [editing, setEditing] = useState<{ target: Target; tab?: string } | null>(null);
    const [adding, setAdding] = useState(false);
    const [platformFilter, setPlatformFilter] = useState('');

    const ready = mounted && isMember;
    const scopesQuery = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: ready });
    const platformsQuery = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });
    const configs = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const bindingsQuery = useQuery({ ...orpc.bindings.list.queryOptions({ input: {} }), enabled: ready });
    const extraRepos = useQuery({ ...orpc.projects.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const pending = useQuery({ ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'pending' } }), enabled: ready && isAdmin, refetchInterval: 30_000 });
    const playbooks = useQuery({ ...orpc.playbooks.list.queryOptions({ input: {} }), enabled: ready });
    const learn = useMutation(
        orpc.playbooks.run.mutationOptions({
            onSuccess: (result) => { toast.success('Learning job started'); void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } }); },
            onError: (error) => toast.error(error.message),
        }),
    );
    const learnNow = (repository: string) => {
        const onboarding = (playbooks.data?.playbooks ?? []).find((playbook) => playbook.slug === 'onboard-repository' && playbook.enabled);
        if (!onboarding) return void toast.error('The onboarding playbook is not enabled');
        learn.mutate({ id: onboarding.id, variables: { repository } });
    };

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.listRepositories.queryKey({ input: {} }) });
        void queryClient.invalidateQueries({ queryKey: orpc.bindings.list.queryKey({ input: {} }) });
    };
    const upsert = useMutation(orpc.agentJobs.upsertRepository.mutationOptions({ onSuccess: refresh, onError: (error) => toast.error(error.message) }));

    const platforms = platformsQuery.data?.platforms ?? [];
    const platformById = new Map(platforms.map((platform) => [platform.id, platform]));
    const allScopes = scopesQuery.data?.scopes ?? [];
    const scopeByKey = new Map(allScopes.map((scope) => [keyOf(scope.platform, scope.id), scope]));
    const bindings = new Map((bindingsQuery.data?.bindings ?? []).map((binding) => [keyOf(binding.sourcePlugin, binding.sourceScope), binding]));
    const configByKey = new Map((configs.data?.repositories ?? []).map((config) => [keyOf(config.sourcePlugin, config.repositoryFullName), config]));
    const withBots = platforms.filter((platform) => platform.bot && platform.provides.includes('work-source'));
    const workSources = platforms.filter((platform) => platform.provides.includes('work-source'));
    const pendingCount = pending.data?.requests.length ?? 0;

    const toTarget = (scope: Scope): Target => ({ platform: scope.platform, id: scope.id, label: scope.label, platformName: scope.platformName, defaultBranch: scope.defaultBranch });
    const configured: Array<{ config: Config; target: Target }> = (configs.data?.repositories ?? []).map((config) => {
        const scope = scopeByKey.get(keyOf(config.sourcePlugin, config.repositoryFullName));
        const target: Target = scope ? toTarget(scope) : { platform: config.sourcePlugin, id: config.repositoryFullName, label: config.repositoryFullName, platformName: platformById.get(config.sourcePlugin)?.name ?? config.sourcePlugin, defaultBranch: config.baseBranch };
        return { config, target };
    });
    const configuredKeys = new Set(configured.map((row) => keyOf(row.target.platform, row.target.id)));
    const available: Array<{ config?: Config; target: Target }> = allScopes
        .filter((scope) => !configuredKeys.has(keyOf(scope.platform, scope.id)))
        .map((scope) => ({ target: toTarget(scope) }));
    const rows: Array<{ config?: Config; target: Target }> = [...configured, ...available].filter((row) => !platformFilter || row.target.platform === platformFilter);
    const unconfigured = available.map((row) => scopeByKey.get(keyOf(row.target.platform, row.target.id))).filter((scope): scope is Scope => Boolean(scope));

    const openProject = (target: Target) => { void navigate({ to: '/repositories', search: { project: projectKeyOf(target.platform, target.id) } }); };
    const backToList = () => { void navigate({ to: '/repositories', search: {} }); };
    const selected = rows.find((row) => projectKeyOf(row.target.platform, row.target.id) === selectedKey);

    /** Where a project's code is: its own repository (the platform hosts code), a bound one, or nowhere yet. */
    const codeOf = (target: Target): { label: string; ok: boolean } => {
        const binding = bindings.get(keyOf(target.platform, target.id));
        if (binding) return binding.enabled ? { label: `${platformById.get(binding.codePlugin)?.name ?? binding.codePlugin}: ${binding.codeRepository}`, ok: true } : { label: 'Binding turned off', ok: false };
        if (platformById.get(target.platform)?.provides.includes('code-host')) return { label: 'Itself', ok: true };
        return { label: 'Not bound yet', ok: false };
    };
    const setEnabled = (target: Target, enabled: boolean, hasConfig: boolean) =>
        upsert.mutate({
            sourcePlugin: target.platform,
            repositoryFullName: target.id,
            enabled,
            ...(target.defaultBranch ? { baseBranch: target.defaultBranch } : {}),
            ...(hasConfig ? {} : { roles: ['issue_solver'] }),
        } as never);

    const loading = !mounted || scopesQuery.isLoading || configs.isLoading;
    const failed = scopesQuery.isError || configs.isError;

    if (selected) {
        return (
            <div>
                <ProjectDetail
                    key={projectKeyOf(selected.target.platform, selected.target.id)}
                    target={selected.target}
                    config={selected.config}
                    binding={bindings.get(keyOf(selected.target.platform, selected.target.id))}
                    platforms={platforms}
                    canWrite={canWrite}
                    onEdit={(tab) => setEditing({ target: selected.target, ...(tab ? { tab } : {}) })}
                    onBack={backToList}
                />
                {editing ? (
                    <ProjectEditor
                        key={keyOf(editing.target.platform, editing.target.id)}
                        where={editing.target}
                        platforms={platforms}
                        binding={bindings.get(keyOf(editing.target.platform, editing.target.id))}
                        config={configByKey.get(keyOf(editing.target.platform, editing.target.id))}
                        initialTab={editing.tab}
                        onClose={() => setEditing(null)}
                    />
                ) : null}
            </div>
        );
    }

    return (
        <div>
            <PageHeader
                title="Projects"
                description="A project is a work scope: a Jira project, a GitLab or GitHub repository. Its page gathers where its code lives, what the agent may do there, and how recent runs went. Nothing runs until you turn it on."
                actions={canWrite ? <div className="flex flex-wrap gap-2"><LearnRepository projects={rows.map((row) => row.target)} /><Button disabled={!unconfigured.length} onClick={() => setAdding(true)}><PlusIcon />Add project</Button></div> : undefined}
            />

            {isAdmin && pendingCount > 0 ? (
                <Alert className="mb-4">
                    <InboxIcon />
                    <AlertTitle>{pendingCount} pending access {pendingCount === 1 ? 'request' : 'requests'}</AlertTitle>
                    <AlertDescription>
                        An agent asked for access to another repository. <Link to="/approvals" className="underline">Review in Approvals</Link>
                    </AlertDescription>
                </Alert>
            ) : null}

            {!platformsQuery.isLoading && !withBots.length ? (
                <Notice tone="info" title="Connect a bot first" className="mb-4">
                    Projects appear once a platform has a bot. <Link to="/bot" className="underline">Set up a bot</Link>
                </Notice>
            ) : null}

            <Tabs defaultValue="projects">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <TabsList>
                        <TabsTrigger value="projects">Projects</TabsTrigger>
                        <TabsTrigger value="boards">Boards (overlays)</TabsTrigger>
                    </TabsList>
                </div>

                <TabsContent value="projects" className="grid gap-4">
                    {withBots.map((platform) => (
                        <Notice key={platform.id} tone="info">
                            On <strong>{platform.name}</strong> the bot reacts to <code>{platform.bot!.handle}</code> and to the label <code>{platform.bot!.handle.replace(/^@/, '')}</code>, in every project you enable below.
                        </Notice>
                    ))}

                    {workSources.length > 1 ? (
                        <SelectField small className="max-w-52" value={platformFilter} clearLabel="All platforms" options={workSources.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setPlatformFilter} />
                    ) : null}

                    {loading ? (
                        <ListSkeleton />
                    ) : failed ? (
                        <Notice tone="err" title="Could not load the projects">
                            {(scopesQuery.error ?? configs.error)?.message}{' '}
                            <Button size="sm" variant="outline" onClick={() => { void scopesQuery.refetch(); void configs.refetch(); }}>Retry</Button>
                        </Notice>
                    ) : !rows.length ? (
                        <EmptyState
                            icon={<FolderGit2Icon />}
                            title="No projects yet"
                            action={canWrite && unconfigured.length ? <Button onClick={() => setAdding(true)}><PlusIcon />Add project</Button> : undefined}
                        >
                            Connect a bot on a platform; its repositories and projects can then be added here.
                        </EmptyState>
                    ) : (
                        <div className="grid gap-3 lg:grid-cols-2">
                            {rows.map(({ config, target }) => {
                                const code = codeOf(target);
                                const extras = (extraRepos.data?.repositories ?? []).filter((repo) => repo.sourcePlugin === target.platform && repo.sourceScope === target.id);
                                const writes = extras.filter((repo) => repo.access === 'write').length;
                                const triggers = config ? [config.allowLabel && 'label', config.allowMention && 'mention', config.allowAssignment && 'assignment', config.triggerOnIssueOpened && 'new issues'].filter(Boolean).join(', ') : '';
                                return (
                                    <div key={projectKeyOf(target.platform, target.id)} className="grid min-w-0 gap-3 rounded-lg border p-4">
                                        <div className="flex min-w-0 items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <button type="button" className="break-words text-left font-medium underline-offset-4 hover:underline" onClick={() => openProject(target)}>{target.label}</button>
                                                <div className="mt-1 flex flex-wrap gap-1">
                                                    <Badge variant="outline">{target.platformName}</Badge>
                                                    {!config ? <StatusBadge tone="warn">No policy set</StatusBadge> : !config.enabled ? <StatusBadge>Turned off</StatusBadge> : null}
                                                </div>
                                            </div>
                                            {config ? (
                                                <SwitchField
                                                    checked={config.enabled}
                                                    disabled={!canWrite || upsert.isPending || (!config.enabled && !code.ok)}
                                                    title={`Enabled for ${target.label}`}
                                                    onChange={(enabled) => setEnabled(target, enabled, true)}
                                                />
                                            ) : null}
                                        </div>

                                        <div className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
                                            <div className="min-w-0">
                                                <p className="text-xs text-muted-foreground">Code repository</p>
                                                {code.ok ? <p className="break-words">{code.label}</p> : <StatusBadge tone="warn">{code.label}</StatusBadge>}
                                            </div>
                                            <div className="min-w-0">
                                                <p className="text-xs text-muted-foreground">Work</p>
                                                {config ? (
                                                    <>
                                                        <div className="flex flex-wrap gap-1">
                                                            {config.roles.map((role) => <Badge key={role} variant="secondary">{ROLE_LABEL[role] ?? role}</Badge>)}
                                                        </div>
                                                        <p className="mt-1 break-words text-xs text-muted-foreground">{triggers ? `Starts by ${triggers}` : 'No way to start work'}</p>
                                                    </>
                                                ) : <p className="text-muted-foreground">Nothing runs until a policy is set.</p>}
                                            </div>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-1 text-xs">
                                            {extras.length ? (
                                                <>
                                                    {extras.length - writes > 0 ? <Badge variant="secondary">{extras.length - writes} read</Badge> : null}
                                                    {writes > 0 ? <Badge>{writes} write</Badge> : null}
                                                </>
                                            ) : <span className="text-muted-foreground">No other repositories</span>}
                                        </div>

                                        <ProjectHealthCell project={projectKeyOf(target.platform, target.id)} />

                                        <div className="flex flex-wrap items-center gap-1 border-t pt-2">
                                            <Button size="sm" variant="outline" onClick={() => openProject(target)}>Open project</Button>
                                            {config && canWrite ? <ProjectActions project={projectKeyOf(target.platform, target.id)} repository={config.repositoryFullName} label={target.label} /> : null}
                                            {config ? (
                                                <Button size="icon-sm" variant="ghost" aria-label={`Learn ${target.label}`} title="Learn this repository into notes and memories" disabled={learn.isPending} onClick={() => learnNow(config.repositoryFullName)}><BrainIcon /></Button>
                                            ) : null}
                                            <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                    <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${target.label}`}><MoreHorizontalIcon /></Button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end">
                                                    <DropdownMenuItem onSelect={() => openProject(target)}>Open project</DropdownMenuItem>
                                                    {config ? <DropdownMenuItem disabled={learn.isPending} onSelect={() => learnNow(config.repositoryFullName)}>Learn repository</DropdownMenuItem> : null}
                                                    <DropdownMenuItem onSelect={() => setEditing({ target, tab: 'general' })}>{config && canWrite ? 'Edit' : config ? 'View' : canWrite ? 'Set up policy' : 'View policy'}</DropdownMenuItem>
                                                    {config && canWrite ? (
                                                        <DropdownMenuItem disabled={!config.enabled && !code.ok} onSelect={() => setEnabled(target, !config.enabled, true)}>
                                                            {config.enabled ? 'Disable' : 'Enable'}
                                                        </DropdownMenuItem>
                                                    ) : null}
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </TabsContent>

                <TabsContent value="boards">
                    <OverlaysTab />
                </TabsContent>
            </Tabs>

            {adding ? (
                <AddProjectDialog
                    scopes={unconfigured}
                    onClose={() => setAdding(false)}
                    onPick={(scope) => { setAdding(false); setEditing({ target: toTarget(scope), tab: 'general' }); }}
                />
            ) : null}

            {editing ? (
                <ProjectEditor
                    key={keyOf(editing.target.platform, editing.target.id)}
                    where={editing.target}
                    platforms={platforms}
                    binding={bindings.get(keyOf(editing.target.platform, editing.target.id))}
                    config={configByKey.get(keyOf(editing.target.platform, editing.target.id))}
                    initialTab={editing.tab}
                    onClose={() => setEditing(null)}
                />
            ) : null}
        </div>
    );
}

/** Pick a repository or board that is not a project yet; the editor opens on it. */
function AddProjectDialog({ scopes, onClose, onPick }: { scopes: Scope[]; onClose: () => void; onPick: (scope: Scope) => void }) {
    const [key, setKey] = useState('');
    const chosen = scopes.find((scope) => keyOf(scope.platform, scope.id) === key);
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Add a project</DialogTitle>
                    <DialogDescription>Pick a repository or board the bot can see. You then choose where its code lives and what the agent may do.</DialogDescription>
                </DialogHeader>
                <SelectField
                    label="Project"
                    value={key}
                    placeholder="Choose a repository or board"
                    options={scopes.map((scope) => ({ value: keyOf(scope.platform, scope.id), label: `${scope.platformName} · ${scope.label}` }))}
                    onChange={setKey}
                />
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button disabled={!chosen} onClick={() => chosen && onPick(chosen)}>Continue</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
