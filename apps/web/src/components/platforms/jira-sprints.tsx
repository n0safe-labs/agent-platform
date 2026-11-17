import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MoveRightIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, ListSkeleton, LoadingButton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { pluginJson } from './plugin-api';
import type { HostStatus } from './types';

type Board = { id: number; name: string };
type Sprint = { id: number; name: string; state?: string; startDate?: string | null; endDate?: string | null };

/** Jira boards and their sprints, and moving one ticket into a sprint (Jira Software). */
export function JiraSprints({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [board, setBoard] = useState<number | ''>('');
    const [sprint, setSprint] = useState<number | ''>('');
    const [number, setNumber] = useState('');
    const [movedUrl, setMovedUrl] = useState<string | null>(null);
    const ticket = Number(number);
    const boards = useQuery({
        queryKey: ['jira-boards', scope],
        enabled: Boolean(scope),
        retry: false,
        staleTime: 60_000,
        queryFn: () => pluginJson<{ ok: true; boards: Board[] }>('jira', `boards?${new URLSearchParams({ scope })}`),
    });
    const sprints = useQuery({
        queryKey: ['jira-sprints', board],
        enabled: board !== '',
        retry: false,
        staleTime: 60_000,
        queryFn: () => pluginJson<{ ok: true; sprints: Sprint[] }>('jira', `sprints?board=${board}`),
    });
    const move = useMutation({
        mutationFn: () =>
            pluginJson<{ ok: true; url: string }>('jira', `sprints/move?${new URLSearchParams({ scope, number: String(ticket), sprint: String(sprint) })}`, { method: 'POST' }),
        onSuccess: (result) => {
            toast.success(`${scope}-${ticket} moved into the sprint`);
            setMovedUrl(result.url);
        },
        onError: (error) => toast.error(error.message),
    });
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><MoveRightIcon className="size-4" />Boards and sprints</CardTitle>
                <CardDescription>Boards of a project (Jira Software), their sprints, and moving a ticket into one of them.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="Jira is not connected">Connect the Jira bot account on the Platforms page to read boards and sprints.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><MoveRightIcon className="size-4" />Boards and sprints{sprints.data ? <DataSourceBadge source="measured" detail={`Jira answered this board with ${sprints.data.sprints.length} sprint(s).`} /> : null}</CardTitle>
                <CardDescription>Boards of a project (Jira Software), their sprints, and moving a ticket into one of them. “not scheduled” means Jira reported no start or end date.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-44 flex-1">
                        <SelectField
                            label="Project"
                            value={scope}
                            options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))}
                            onChange={(value) => { setScope(String(value)); setBoard(''); setSprint(''); }}
                        />
                    </div>
                    <div className="min-w-44 flex-1">
                        <SelectField<number>
                            label="Board"
                            value={board}
                            options={(boards.data?.boards ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
                            onChange={(value) => { setBoard(value === '' ? '' : Number(value)); setSprint(''); }}
                            disabled={boards.isLoading}
                            placeholder={boards.isError ? 'Could not list boards' : 'Pick a board…'}
                        />
                    </div>
                </div>
                {boards.isError ? <Notice tone="warn" title="Could not list the boards">{boards.error.message}</Notice> : null}
                {boards.data && !boards.data.boards.length ? <p className="text-sm text-muted-foreground">No board visible for this project on this Jira instance.</p> : null}
                {sprints.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : sprints.isError ? (
                    <Notice tone="warn" title="Could not list the sprints">{sprints.error.message}</Notice>
                ) : sprints.data?.sprints.length ? (
                    <ul className="grid gap-1">
                        {sprints.data.sprints.map((entry) => (
                            <li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                <StatusBadge tone={entry.state === 'active' ? 'ok' : entry.state === 'closed' ? 'plain' : 'info'}>{entry.state ?? 'sprint'}</StatusBadge>
                                <span className="min-w-0 flex-1 break-words">{entry.name}</span>
                                <span className="text-xs text-muted-foreground">
                                    {entry.startDate?.slice(0, 10) || 'not scheduled'} → {entry.endDate?.slice(0, 10) || 'not scheduled'}
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : board !== '' ? (
                    <p className="text-sm text-muted-foreground">This board has no sprint.</p>
                ) : null}
                <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed p-2.5">
                    <div className="min-w-40 flex-1">
                        <SelectField<number>
                            label="Sprint"
                            value={sprint}
                            options={(sprints.data?.sprints ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
                            onChange={(value) => setSprint(value === '' ? '' : Number(value))}
                            disabled={!sprints.data?.sprints.length}
                            placeholder="Pick a sprint…"
                        />
                    </div>
                    <Field label="Ticket" htmlFor="jira-sprint-ticket" hint="The ticket number inside the project.">
                        <Input id="jira-sprint-ticket" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" />
                    </Field>
                    <LoadingButton
                        size="sm"
                        loading={move.isPending}
                        disabled={!scope || sprint === '' || !Number.isInteger(ticket) || ticket <= 0}
                        onClick={() => move.mutate()}
                    >
                        <MoveRightIcon />Move into sprint
                    </LoadingButton>
                    {movedUrl ? <a href={movedUrl} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open the ticket</a> : null}
                </div>
            </CardContent>
        </Card>
    );
}
