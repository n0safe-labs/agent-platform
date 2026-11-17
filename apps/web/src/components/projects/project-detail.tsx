import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ExternalLinkIcon, GlobeIcon, Link2Icon, PlayIcon, Settings2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState, ListSkeleton, PageHeader, StatusBadge } from '@/components/app/kit';
import { ReachableList, useReachable } from '@/components/links/shared';
import { ProjectActions } from '@/components/projects/action-menu';
import { ProjectHealthCell } from '@/components/projects/health-cell';
import { codeLocation, POLICY_SOURCE_LABEL, policyFacts, repositoryScope, runtimeFacts, scopeEnvironments, scopeKnowledge, type Fact, type PolicySource } from '@/components/projects/project-facts';
import { LearnRepository } from '@/components/projects/learn-repository';
import type { Binding, Config, Platform, Target } from '@/components/projects/types';
import { orpc } from '@/lib/api';
import { TRIGGER_LABEL, duration, relativeTime, stateMeta } from '@/lib/format';

type Outputs = InferContractRouterOutputs<AppContract>;
type Environment = Outputs['environments']['overview']['environments'][number];

/** One project page: repository facts, what agents may do here, and the runs that prove it. */
export function ProjectDetail({ target, config, binding, platforms, canWrite, onEdit, onBack }: {
    target: Target;
    config?: Config;
    binding?: Binding;
    platforms: Platform[];
    canWrite: boolean;
    onEdit: (tab?: string) => void;
    onBack: () => void;
}) {
    const scope = `${target.platform}:${target.id}`;
    const platform = platforms.find((entry) => entry.id === target.platform);
    const code = codeLocation(target, binding, platform);
    const repoScope = repositoryScope(code);

    const extraRepos = useQuery(orpc.projects.listRepositories.queryOptions({ input: { sourcePlugin: target.platform, sourceScope: target.id } }));
    const reachable = useReachable(target.platform, target.id);
    const environments = useQuery(orpc.environments.overview.queryOptions({ input: {} }));
    const knowledge = useQuery(orpc.knowledge.overview.queryOptions({ input: {} }));
    const settings = useQuery(orpc.settings.overview.queryOptions({ input: { scope } }));
    const plugins = useQuery(orpc.plugins.list.queryOptions({ input: {} }));
    const jobs = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { repositoryFullName: code.repository, limit: 50 } }), enabled: code.mode !== 'none' && Boolean(code.repository) });

    const nameOf = (id: string) => (plugins.data?.plugins ?? []).find((plugin) => plugin.id === id)?.name ?? id;
    const extras = extraRepos.data?.repositories ?? [];
    const facts = config ? policyFacts(config, extras, settings.data) : [];
    const runtime = config ? runtimeFacts(config, nameOf) : [];
    const sources = scopeKnowledge(knowledge.data?.sources ?? [], scope);
    const places = scopeEnvironments(environments.data?.environments ?? [], [scope, ...(repoScope ? [repoScope] : [])]);
    const projectJobs = (jobs.data?.jobs ?? []).filter((job) => job.sourcePlugin === target.platform && job.sourceScope === target.id).slice(0, 6);
    const runsState = projectJobs.length ? 'measured' as const : jobs.data?.hasMore ? 'unreported' as const : 'empty' as const;
    const repository = code.mode === 'none' ? '' : code.repository;

    return (
        <div className="grid gap-4">
            <PageHeader
                back={<Button size="sm" variant="ghost" className="-ml-2" onClick={onBack}>All projects</Button>}
                title={<span className="break-words">{target.label}</span>}
                description={`${target.platformName} project · default branch ${target.defaultBranch || config?.baseBranch || 'not reported'}`}
                actions={canWrite ? (
                    <>
                        <ProjectActions project={scope} repository={repository} label={target.label} text="Run a job" />
                        <LearnRepository projects={[target]} />
                        <Button onClick={() => onEdit('general')}><Settings2Icon />Edit policy</Button>
                    </>
                ) : (
                    <Button variant="outline" onClick={() => onEdit('general')}><Settings2Icon />View policy</Button>
                )}
            />

            <section className="grid gap-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{target.platformName}</Badge>
                    <StatusBadge tone={config?.enabled ? 'ok' : 'plain'}>{config ? (config.enabled ? 'Enabled' : 'Turned off') : 'No policy set'}</StatusBadge>
                    <StatusBadge tone={code.mode === 'none' ? 'warn' : 'ok'}>{code.mode === 'none' ? code.label : `Code in ${code.label}`}</StatusBadge>
                    <span className="ml-auto"><ProjectHealthCell project={scope} /></span>
                </div>
                {code.mode === 'none' ? (
                    <EmptyState
                        icon={<GlobeIcon />}
                        title="No repository connected"
                        action={<Button size="sm" variant="outline" onClick={() => onEdit('general')}>{canWrite ? 'Choose a repository' : 'View code settings'}</Button>}
                    >
                        This project has nowhere to apply the work yet.
                    </EmptyState>
                ) : null}
            </section>

            <Panel title="What agents may do" hint={config ? 'Each value says whether it is a project override or inherited.' : undefined}>
                {!config ? (
                    <EmptyState
                        icon={<PlayIcon />}
                        title="No policy set"
                        action={<Button size="sm" variant="outline" onClick={() => onEdit('general')}>{canWrite ? 'Set up the policy' : 'View the inherited policy'}</Button>}
                    >
                        Nothing runs here until the project has a policy.
                    </EmptyState>
                ) : (
                    <>
                        {settings.isError ? <p className="text-xs text-warning">Global settings could not be read; inherited values may be missing.</p> : null}
                        <FactGrid facts={facts} />
                    </>
                )}
            </Panel>

            {config ? (
                <Panel title="Harness and provider" hint="What drives this project's jobs and which model they talk to.">
                    <FactGrid facts={runtime} />
                </Panel>
            ) : null}

            <Panel title="Environments" hint="Where changes may be tried. A protected environment is only ever read.">
                {environments.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : environments.isError ? (
                    <p className="text-sm text-muted-foreground">Could not load the environments: {environments.error.message}</p>
                ) : places.length ? (
                    <div className="grid gap-2 sm:grid-cols-2">
                        {places.map((environment) => <EnvironmentCard key={environment.id} environment={environment} />)}
                    </div>
                ) : (
                    <EmptyState icon={<GlobeIcon />} title="No environment registered" action={<Button size="sm" variant="outline" asChild><Link to="/environments">Register an environment</Link></Button>}>
                        Agents will ask before testing anywhere else.
                    </EmptyState>
                )}
            </Panel>

            <Panel title="Knowledge sources" hint="What agents may read before they answer. Global sources are inherited by every project.">
                {knowledge.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : knowledge.isError ? (
                    <p className="text-sm text-muted-foreground">Could not load the knowledge sources: {knowledge.error.message}</p>
                ) : sources.own.length || sources.shared.length ? (
                    <ul className="grid gap-2">
                        {[...sources.own.map((source) => ({ source, inherited: false })), ...sources.shared.map((source) => ({ source, inherited: true }))].map(({ source, inherited }) => (
                            <li key={source.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
                                <span className="min-w-0 break-all font-medium">{source.name}</span>
                                <Badge variant="secondary" className="font-normal">{source.kind}</Badge>
                                <span className="text-xs text-muted-foreground">{source.docCount} page{source.docCount === 1 ? '' : 's'}</span>
                                <StatusBadge tone={source.status === 'error' ? 'err' : source.status === 'syncing' ? 'info' : 'plain'}>{source.status}</StatusBadge>
                                <span className="ml-auto"><Provenance source={inherited ? 'global' : 'project'} /></span>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState icon={<GlobeIcon />} title="No knowledge source" action={<Button size="sm" variant="outline" asChild><Link to="/knowledge">Add a source</Link></Button>}>
                        Nothing is indexed for this project yet.
                    </EmptyState>
                )}
            </Panel>

            <Panel title="Linked platforms" hint="Other platforms this project reaches through a link.">
                <div className="grid gap-3">
                    {reachable.isLoading ? <span className="text-sm text-muted-foreground">…</span> : reachable.targets.length ? <ReachableList targets={reachable.targets} showCapabilities /> : <p className="text-sm text-muted-foreground">No platform link covers this project.</p>}
                    <div><Button size="sm" variant="outline" asChild><Link to="/links"><Link2Icon />Manage links</Link></Button></div>
                </div>
            </Panel>

            <Panel
                title="Recent runs"
                hint={repository ? `Jobs for ${repository}, newest first.` : 'No repository, so no runs.'}
                aside={!jobs.isLoading && !jobs.isError && code.mode !== 'none' ? <DataSourceBadge source={runsState} detail="Counted from the job runtime; only finished and running jobs are shown." /> : null}
            >
                {code.mode === 'none' ? (
                    <EmptyState
                        icon={<PlayIcon />}
                        title="No runs yet"
                        action={<Button size="sm" variant="outline" onClick={() => onEdit('general')}>{canWrite ? 'Connect a repository' : 'View code settings'}</Button>}
                    >
                        A run needs a repository to work in.
                    </EmptyState>
                ) : jobs.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : jobs.isError ? (
                    <p className="text-sm text-muted-foreground">Could not load the runs: {jobs.error.message}</p>
                ) : !projectJobs.length ? (
                    <EmptyState
                        icon={<PlayIcon />}
                        title="No runs yet"
                        action={canWrite ? <ProjectActions project={scope} repository={repository} label={target.label} text="Run a job" /> : undefined}
                    >
                        Runs appear here with their measured result, duration and link to the job.
                    </EmptyState>
                ) : (
                    <ul className="grid gap-2">
                        {projectJobs.map((job) => {
                            const meta = stateMeta(job);
                            return (
                                <li key={job.id} className="grid min-w-0 gap-1 rounded-lg border p-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                                        <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="min-w-0 break-words font-medium underline-offset-4 hover:underline">
                                            {job.sourceRef || job.id.slice(0, 8)}
                                        </Link>
                                        <span className="text-xs text-muted-foreground">{TRIGGER_LABEL[job.trigger] ?? job.trigger}</span>
                                        {job.pullRequestUrl ? (
                                            <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" className="text-xs underline">Pull request <ExternalLinkIcon className="inline size-3" /></a>
                                        ) : null}
                                    </div>
                                    <p className="truncate text-sm text-muted-foreground" title={job.issueTitle ?? undefined}>{job.issueTitle ?? 'No title'}</p>
                                    <p className="text-xs text-muted-foreground">
                                        {job.durationMs === null ? 'Duration not reported' : duration(job.durationMs)}
                                        {job.finishedAt ? ` · finished ${relativeTime(job.finishedAt)}` : job.startedAt ? ` · started ${relativeTime(job.startedAt)}` : ' · queued'}
                                    </p>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Panel>
        </div>
    );
}

function Panel({ title, hint, aside, children }: { title: string; hint?: string | undefined; aside?: ReactNode; children: ReactNode }) {
    return (
        <section className="grid gap-3 rounded-lg border p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-base font-semibold tracking-tight">{title}</h2>
                    {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
                </div>
                {aside}
            </div>
            {children}
        </section>
    );
}

function Provenance({ source }: { source: PolicySource }) {
    const tone = source === 'project' ? 'info' : source === 'unset' ? 'warn' : 'plain';
    return <StatusBadge tone={tone} className="shrink-0 text-[10px] font-normal">{POLICY_SOURCE_LABEL[source]}</StatusBadge>;
}

function FactGrid({ facts }: { facts: Fact[] }) {
    return (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {facts.map((fact) => (
                <div key={fact.key} className="grid min-w-0 gap-1 rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="text-xs font-medium text-muted-foreground">{fact.label}</span>
                        <Provenance source={fact.source} />
                    </div>
                    <p className="break-words text-sm">{fact.value}</p>
                    {fact.detail ? <p className="break-words text-xs text-muted-foreground">{fact.detail}</p> : null}
                </div>
            ))}
        </div>
    );
}

function EnvironmentCard({ environment }: { environment: Environment }) {
    return (
        <div className="grid min-w-0 gap-1 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-all font-medium">{environment.name}</span>
                <Badge variant="secondary" className="font-normal">{environment.kind}</Badge>
                {environment.scope === 'global' ? <Badge variant="outline" className="font-normal">Global</Badge> : null}
                {environment.status === 'proposed' ? <StatusBadge tone="warn">Proposed</StatusBadge> : null}
                {environment.status === 'retired' ? <StatusBadge>Retired</StatusBadge> : null}
            </div>
            <div className="flex flex-wrap gap-1">
                {environment.protected ? <StatusBadge tone="err">Protected · never written to</StatusBadge> : environment.allowWrites ? <StatusBadge tone="warn">Writes allowed</StatusBadge> : <Badge variant="outline">Read-only</Badge>}
                {environment.lastResult === 'pass' ? <StatusBadge tone="ok">Last test passed</StatusBadge> : environment.lastResult === 'fail' ? <StatusBadge tone="err">Last test failed</StatusBadge> : <Badge variant="outline">Not tested yet</Badge>}
            </div>
            {environment.baseUrl ? <a href={environment.baseUrl} target="_blank" rel="noreferrer" className="break-all text-xs underline">{environment.baseUrl}</a> : null}
        </div>
    );
}
