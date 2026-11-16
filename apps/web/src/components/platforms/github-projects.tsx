import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns3Icon, MoveRightIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';

const PLATFORM = 'github';

/**
 * Compact Projects (v2) board: the owner's boards with their single-select fields (usually Status),
 * and a one-call move of an issue or pull request to another option.
 */
export function GithubProjects({ repository }: { repository: string }) {
    const [projectId, setProjectId] = useState('');
    const [fieldId, setFieldId] = useState('');
    const [optionId, setOptionId] = useState('');
    const [number, setNumber] = useState('');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const queryClient = useQueryClient();
    const projects = useQuery({
        ...orpc.codeHost.projectFields.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const move = useMutation(
        orpc.codeHost.moveProjectItem.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the move');
                else {
                    toast.success(`Moved #${number} to ${optionId ? optionName() : 'the chosen option'}`);
                    void queryClient.invalidateQueries({ queryKey: orpc.codeHost.projectFields.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository } }) });
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const board = projects.data?.projects.find((entry) => entry.id === projectId);
    const field = board?.fields.find((entry) => entry.id === fieldId);
    const optionName = () => field?.options.find((entry) => entry.id === optionId)?.name ?? optionId;
    const itemNumber = Number(number);
    const ready = Boolean(projectId && fieldId && optionId) && Number.isInteger(itemNumber) && itemNumber > 0;
    if (projects.isLoading) return <Skeleton className="h-20 lg:col-span-2" />;
    if (projects.isError) return <Notice tone="warn" title="Could not read the project boards">{projects.error.message}</Notice>;
    if (!projects.data) return <p className="text-sm text-muted-foreground lg:col-span-2">This platform does not expose project boards.</p>;
    return (
        <section className="grid gap-2 lg:col-span-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><Columns3Icon className="size-3.5" />Projects (v2)</h3>
            {!projects.data.projects.length ? (
                <p className="text-sm text-muted-foreground">{projects.data.notes[0] ?? 'No board visible for this owner.'}</p>
            ) : (
                <>
                    <div className="grid gap-2 sm:grid-cols-3">
                        <Field label="Board" htmlFor="project-board">
                            <select id="project-board" className="h-9 rounded-md border bg-background px-2 text-sm" value={projectId} onChange={(event) => { setProjectId(event.target.value); setFieldId(''); setOptionId(''); }}>
                                <option value="">Pick a board…</option>
                                {projects.data.projects.map((project) => <option key={project.id} value={project.id}>{project.title} ({project.owner})</option>)}
                            </select>
                        </Field>
                        <Field label="Field" htmlFor="project-field">
                            <select id="project-field" className="h-9 rounded-md border bg-background px-2 text-sm" value={fieldId} onChange={(event) => { setFieldId(event.target.value); setOptionId(''); }} disabled={!board}>
                                <option value="">Pick a single-select field…</option>
                                {(board?.fields ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                            </select>
                        </Field>
                        <Field label="Option" htmlFor="project-option">
                            <select id="project-option" className="h-9 rounded-md border bg-background px-2 text-sm" value={optionId} onChange={(event) => setOptionId(event.target.value)} disabled={!field}>
                                <option value="">Pick an option…</option>
                                {(field?.options ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                            </select>
                        </Field>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                        <Field label="Issue or PR number" htmlFor="project-item-number"><Input id="project-item-number" className="w-32" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" /></Field>
                        <Field label="Kind" htmlFor="project-item-kind">
                            <select id="project-item-kind" className="h-9 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(event) => setKind(event.target.value as 'issue' | 'pull_request')}>
                                <option value="issue">Issue</option>
                                <option value="pull_request">Pull request</option>
                            </select>
                        </Field>
                        <LoadingButton
                            size="sm"
                            loading={move.isPending}
                            disabled={!ready}
                            onClick={() => move.mutate({ platform: PLATFORM, repositoryFullName: repository, number: itemNumber, kind, projectId, fieldId, optionId })}
                        >
                            <MoveRightIcon />Move to {optionName()}
                        </LoadingButton>
                    </div>
                    {field?.options.length ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            {field.options.map((option) => <Badge key={option.id} variant={option.id === optionId ? 'default' : 'outline'} className="font-normal">{option.name}</Badge>)}
                        </div>
                    ) : null}
                    <p className="text-xs text-muted-foreground">Moving an item needs the App&apos;s Projects permission, and the item must already be on the board. {projects.data.notes.join(' ')}</p>
                </>
            )}
            {move.data && !move.data.ok ? <Notice tone="err" title="GitHub refused the move">{move.data.message}</Notice> : null}
        </section>
    );
}
