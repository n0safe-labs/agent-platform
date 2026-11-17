import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { LayersIcon, PlayIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ListSkeleton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge, countSource } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { pluginJson } from './plugin-api';
import type { HostStatus } from './types';

type Project = { id: string; name: string; url: string; state?: string; progress?: number | null };
type Cycle = { id: string; name?: string | null; number: number; startsAt: string; endsAt: string; completedAt?: string | null; progress?: number | null };
type Issue = { identifier: string; title: string; url: string; state: string | null; assignee: string | null; updatedAt: string };

/** Linear projects and cycles, issues filtered by them, and a job started from one issue. */
export function LinearProjects({ status }: { status: HostStatus }) {
    const [team, setTeam] = useState(status.scopes[0]?.id ?? '');
    const [project, setProject] = useState('');
    const [cycle, setCycle] = useState('');
    const projects = useQuery({
        queryKey: ['linear-projects'],
        retry: false,
        staleTime: 60_000,
        queryFn: () => pluginJson<{ ok: true; projects: Project[] }>('linear', 'projects'),
    });
    const cycles = useQuery({
        queryKey: ['linear-cycles', team],
        enabled: Boolean(team),
        retry: false,
        staleTime: 60_000,
        queryFn: () => pluginJson<{ ok: true; cycles: Cycle[] }>('linear', `cycles?${new URLSearchParams({ team })}`),
    });
    const params = new URLSearchParams({ team, ...(project ? { project } : {}), ...(cycle ? { cycle } : {}) });
    const issues = useQuery({
        queryKey: ['linear-issues', team, project, cycle],
        enabled: Boolean(team || project || cycle),
        retry: false,
        staleTime: 15_000,
        queryFn: () => pluginJson<{ ok: true; issues: Issue[] }>('linear', `issues?${params}`),
    });
    const create = useMutation(
        orpc.agentJobs.create.mutationOptions({
            onSuccess: ({ job, created }) => toast.success(created ? `Job ${job.id} started` : `That work is already running as ${job.id}`),
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><LayersIcon className="size-4" />Projects and cycles</CardTitle>
                <CardDescription>Linear projects, team cycles and their issues.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="Linear is not connected">Add the Linear API key on the Platforms page to read projects, cycles and issues.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    const selectedCycle = cycles.data?.cycles.find((entry) => entry.id === cycle);
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><LayersIcon className="size-4" />Projects and cycles{issues.data ? <DataSourceBadge source="measured" detail={`Linear answered this filter with ${issues.data.issues.length} issue(s), at most 25.`} /> : null}</CardTitle>
                <CardDescription>Linear projects and team cycles, the issues that belong to them, and a job started from one issue (the code repository comes from the team's binding). The issue list is capped at 25.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-40 flex-1">
                        <SelectField
                            label="Team"
                            value={team}
                            options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))}
                            onChange={(value) => { setTeam(String(value)); setCycle(''); }}
                            clearLabel="Any team"
                        />
                    </div>
                    <div className="min-w-44 flex-1">
                        <SelectField
                            label="Project"
                            value={project}
                            options={(projects.data?.projects ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
                            onChange={(value) => setProject(String(value))}
                            clearLabel="Any project"
                            disabled={projects.isLoading}
                        />
                    </div>
                    <div className="min-w-44 flex-1">
                        <SelectField
                            label="Cycle"
                            value={cycle}
                            options={(cycles.data?.cycles ?? []).map((entry) => ({ value: entry.id, label: entry.name ?? `Cycle ${entry.number}` }))}
                            onChange={(value) => setCycle(String(value))}
                            clearLabel="Any cycle"
                            disabled={!team || cycles.isLoading}
                            placeholder={team ? 'Pick a cycle…' : 'Pick a team first'}
                        />
                    </div>
                </div>
                {projects.isError ? <Notice tone="warn" title="Could not list the projects">{projects.error.message}</Notice> : null}
                {cycles.isError ? <Notice tone="warn" title="Could not list the cycles">{cycles.error.message}</Notice> : null}
                {cycles.data && !cycles.data.cycles.length ? <p className="text-sm text-muted-foreground">This team has no cycle.</p> : null}
                {selectedCycle ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                        <span className="font-medium">{selectedCycle.name ?? `Cycle ${selectedCycle.number}`}</span>
                        <span className="text-muted-foreground">{selectedCycle.startsAt.slice(0, 10)} → {selectedCycle.endsAt.slice(0, 10)}</span>
                        {selectedCycle.completedAt ? <span className="text-muted-foreground">completed {relativeTime(selectedCycle.completedAt)}</span> : null}
                        <DataSourceBadge source={countSource(selectedCycle.progress)} detail={selectedCycle.progress === null || selectedCycle.progress === undefined ? 'Linear did not report progress for this cycle. That is not zero.' : `Linear reports ${selectedCycle.progress}% complete.`} />
                        <span className="text-muted-foreground">{selectedCycle.progress === null || selectedCycle.progress === undefined ? 'progress not reported' : `${selectedCycle.progress}% complete`}</span>
                    </div>
                ) : null}
                {issues.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : issues.isError ? (
                    <Notice tone="warn" title="Could not list the issues">{issues.error.message}</Notice>
                ) : issues.data?.issues.length ? (
                    <ul className="grid gap-1">
                        {issues.data.issues.map((issue) => {
                            const cut = issue.identifier.lastIndexOf('-');
                            const scope = issue.identifier.slice(0, cut);
                            const number = Number(issue.identifier.slice(cut + 1));
                            return (
                                <li key={issue.identifier} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                    <span className="font-mono text-xs">{issue.identifier}</span>
                                    <StatusBadge tone={issue.state ? 'info' : 'plain'}>{issue.state ?? 'no state'}</StatusBadge>
                                    <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                                    <span className="text-xs text-muted-foreground">{issue.assignee ? `${issue.assignee} · ` : ''}{relativeTime(issue.updatedAt)}</span>
                                    <a href={issue.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={!Number.isInteger(number) || create.isPending}
                                        onClick={() => create.mutate({ platform: 'linear', repositoryFullName: scope, issueNumber: number, issueTitle: issue.title, issueUrl: issue.url, targetType: 'issue' })}
                                    >
                                        <PlayIcon />Start job
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">No issue matches this team, project and cycle.</p>
                )}
                {issues.data && issues.data.issues.length >= 25 ? <p className="text-xs text-muted-foreground">Showing the first 25 issues; narrow the team, project or cycle to see others.</p> : null}
            </CardContent>
        </Card>
    );
}
