import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon, Columns3Icon, MoveRightIcon, PlusIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';

const PLATFORM = 'github';
const BULK_LIMIT = 20;

/** Values a field accepts, mapped to the contract's one-key value object. */
function fieldValue(type: string | undefined, optionId: string, iterationId: string, text: string): { value?: Record<string, unknown>; ready: boolean } {
    const trimmed = text.trim();
    if (type === 'single-select') return { value: optionId ? { optionId } : undefined, ready: Boolean(optionId) };
    if (type === 'iteration') return { value: iterationId ? { iterationId } : undefined, ready: Boolean(iterationId) };
    if (type === 'date') return { value: trimmed ? { date: trimmed } : undefined, ready: /^\d{4}-\d{2}-\d{2}$/.test(trimmed) };
    if (type === 'number') return { value: trimmed ? { number: Number(trimmed) } : undefined, ready: trimmed !== '' && Number.isFinite(Number(trimmed)) };
    if (type === 'text') return { value: trimmed ? { text: trimmed } : undefined, ready: Boolean(trimmed) };
    return { value: undefined, ready: false };
}

/**
 * Projects (v2) board: single-select moves, text/number/date/iteration values, bounded bulk writes and one page of
 * boards at a time (GitHub caps `projectsV2` at 20 per page).
 */
export function GithubProjects({ repository }: { repository: string }) {
    const [cursor, setCursor] = useState('');
    const [previous, setPrevious] = useState<string[]>([]);
    const [projectId, setProjectId] = useState('');
    const [fieldId, setFieldId] = useState('');
    const [optionId, setOptionId] = useState('');
    const [iterationId, setIterationId] = useState('');
    const [text, setText] = useState('');
    const [number, setNumber] = useState('');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const [bulk, setBulk] = useState('');
    const [addMode, setAddMode] = useState<'existing' | 'draft'>('existing');
    const [addNumber, setAddNumber] = useState('');
    const [addTitle, setAddTitle] = useState('');
    const [addBody, setAddBody] = useState('');
    const [addDefault, setAddDefault] = useState(false);
    const queryClient = useQueryClient();
    const projects = useQuery({
        ...orpc.codeHost.projectFields.queryOptions({ input: { platform: PLATFORM, repositoryFullName: repository, ...(cursor ? { after: cursor } : {}) } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const write = useMutation(
        orpc.codeHost.setProjectItemField.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the change');
                else toast.success(`#${number} updated`);
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.projectFields.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository, ...(cursor ? { after: cursor } : {}) } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const writeMany = useMutation(
        orpc.codeHost.bulkMoveProjectItems.mutationOptions({
            onSuccess: (result) => {
                const failed = result.results.filter((entry) => !entry.ok);
                if (failed.length) toast.error(`${failed.length} of ${result.results.length} items were refused`);
                else toast.success(`${result.results.length} items updated`);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const addItem = useMutation(
        orpc.codeHost.addProjectItem.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused to add the item');
                else {
                    toast.success(result.draft ? 'Draft issue created on the board' : 'Added to the board');
                    setAddNumber('');
                    setAddTitle('');
                    setAddBody('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.projectFields.queryKey({ input: { platform: PLATFORM, repositoryFullName: repository, ...(cursor ? { after: cursor } : {}) } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const board = projects.data?.projects.find((entry) => entry.id === projectId);
    const field = board?.fields.find((entry) => entry.id === fieldId);
    const optionName = () => field?.options.find((entry) => entry.id === optionId)?.name ?? field?.iterations?.find((entry) => entry.id === iterationId)?.title ?? (text.trim() || 'the chosen value');
    const itemNumber = Number(number);
    const current = fieldValue(field?.type, optionId, iterationId, field?.type === 'number' ? number : text);
    const singleReady = Boolean(projectId && fieldId) && current.ready && Number.isInteger(itemNumber) && itemNumber > 0;
    const bulkNumbers = [...new Set(bulk.split(/[\s,]+/).map((entry) => Number(entry)).filter((entry) => Number.isInteger(entry) && entry > 0))];
    const bulkReady = Boolean(projectId && fieldId) && current.ready && bulkNumbers.length > 0 && bulkNumbers.length <= BULK_LIMIT;
    const addNumberValue = Number(addNumber);
    const addReady = Boolean(projectId) && (addMode === 'draft' ? Boolean(addTitle.trim()) : Number.isInteger(addNumberValue) && addNumberValue > 0) && !addItem.isPending;
    const defaultsReady = Boolean(addDefault && fieldId && current.ready);
    const goNext = () => {
        if (!projects.data?.nextCursor) return;
        setPrevious((current) => [...current, cursor]);
        setCursor(projects.data.nextCursor);
        setProjectId('');
        setFieldId('');
    };
    const goBack = () => {
        const back = previous[previous.length - 1] ?? '';
        setPrevious((current) => current.slice(0, -1));
        setCursor(back);
        setProjectId('');
        setFieldId('');
    };
    if (projects.isLoading) return <Skeleton className="h-20 lg:col-span-2" />;
    if (projects.isError) return <Notice tone="warn" title="Could not read the project boards">{projects.error.message}</Notice>;
    if (!projects.data) return <p className="text-sm text-muted-foreground lg:col-span-2">This platform does not expose project boards.</p>;
    return (
        <section className="grid gap-2 lg:col-span-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><Columns3Icon className="size-3.5" />Projects (v2)<DataSourceBadge source={projects.data.projects.length ? 'measured' : 'unreported'} detail="Boards read from the owner's Projects (v2) connection; GitHub returns at most 20 per page." /></h3>
                <div className="flex items-center gap-1">
                    <button type="button" aria-label="Previous board page" className="rounded-md p-1 text-muted-foreground hover:bg-muted disabled:opacity-40" disabled={!previous.length} onClick={goBack}><ChevronLeftIcon className="size-4" /></button>
                    <button type="button" aria-label="Next board page" className="rounded-md p-1 text-muted-foreground hover:bg-muted disabled:opacity-40" disabled={!projects.data.nextCursor} onClick={goNext}><ChevronRightIcon className="size-4" /></button>
                </div>
            </div>
            {!projects.data.projects.length ? (
                <p className="text-sm text-muted-foreground">{projects.data.notes[0] ?? 'No board visible for this owner.'}</p>
            ) : (
                <>
                    <div className="grid gap-2 sm:grid-cols-3">
                        <Field label="Board" htmlFor="project-board">
                            <select id="project-board" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={projectId} onChange={(event) => { setProjectId(event.target.value); setFieldId(''); setOptionId(''); setIterationId(''); setText(''); setNumber(''); }}>
                                <option value="">Pick a board…</option>
                                {projects.data.projects.map((project) => <option key={project.id} value={project.id}>{project.title} ({project.owner})</option>)}
                            </select>
                        </Field>
                        <Field label="Field" htmlFor="project-field">
                            <select id="project-field" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={fieldId} onChange={(event) => { setFieldId(event.target.value); setOptionId(''); setIterationId(''); setText(''); setNumber(''); }} disabled={!board}>
                                <option value="">Pick a field…</option>
                                {(board?.fields ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name} ({entry.type})</option>)}
                            </select>
                        </Field>
                        <Field label="Value" htmlFor="project-value">
                            {field?.type === 'single-select' ? (
                                <select id="project-value" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={optionId} onChange={(event) => setOptionId(event.target.value)}>
                                    <option value="">Pick an option…</option>
                                    {field.options.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                                </select>
                            ) : field?.type === 'iteration' ? (
                                <select id="project-value" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={iterationId} onChange={(event) => setIterationId(event.target.value)}>
                                    <option value="">Pick an iteration…</option>
                                    {(field.iterations ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
                                </select>
                            ) : field?.type === 'date' ? (
                                <Input id="project-value" type="date" value={text} onChange={(event) => setText(event.target.value)} />
                            ) : field?.type === 'number' ? (
                                <Input id="project-value" inputMode="decimal" value={number} onChange={(event) => setNumber(event.target.value)} />
                            ) : (
                                <Input id="project-value" value={text} onChange={(event) => setText(event.target.value)} disabled={!field} placeholder={field?.type === 'text' ? 'Text' : 'Pick a field first'} />
                            )}
                        </Field>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                        <Field label="Issue or PR number" htmlFor="project-item-number"><Input id="project-item-number" className="w-32" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="42" /></Field>
                        <Field label="Kind" htmlFor="project-item-kind">
                            <select id="project-item-kind" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={kind} onChange={(event) => setKind(event.target.value as 'issue' | 'pull_request')}>
                                <option value="issue">Issue</option>
                                <option value="pull_request">Pull request</option>
                            </select>
                        </Field>
                        <LoadingButton
                            size="sm"
                            loading={write.isPending}
                            disabled={!singleReady}
                            onClick={() => write.mutate({ platform: PLATFORM, repositoryFullName: repository, number: itemNumber, kind, projectId, fieldId, value: current.value as never })}
                        >
                            <MoveRightIcon />Set {optionName()}
                        </LoadingButton>
                    </div>
                    <div className="grid gap-2 rounded-md border p-2.5">
                        <p className="text-xs font-medium text-muted-foreground">Bulk write (max {BULK_LIMIT} items, same kind and value)</p>
                        <Textarea aria-label="Issue or PR numbers" rows={2} value={bulk} onChange={(event) => setBulk(event.target.value)} placeholder="12, 15, 21" />
                        <div className="flex flex-wrap items-center gap-2">
                            <LoadingButton
                                size="sm"
                                loading={writeMany.isPending}
                                disabled={!bulkReady}
                                onClick={() => writeMany.mutate({ platform: PLATFORM, repositoryFullName: repository, items: bulkNumbers.map((entry) => ({ number: entry, kind })), projectId, fieldId, value: current.value as never })}
                            >
                                <MoveRightIcon />Set on {bulkNumbers.length || '…'} item{bulkNumbers.length === 1 ? '' : 's'}
                            </LoadingButton>
                            <span className="text-xs text-muted-foreground">{bulkNumbers.length > BULK_LIMIT ? `Too many: ${bulkNumbers.length} (max ${BULK_LIMIT})` : 'Items must already be on the board.'}</span>
                        </div>
                        {writeMany.data ? (
                            <ul className="grid gap-0.5 text-xs">
                                {writeMany.data.results.map((entry) => (
                                    <li key={entry.number} className="flex items-center gap-2">
                                        <Badge variant={entry.ok ? 'secondary' : 'destructive'} className="font-normal">{entry.ok ? 'ok' : 'refused'}</Badge>
                                        <span>#{entry.number}</span>
                                        {entry.message ? <span className="min-w-0 break-words text-muted-foreground" title={entry.message}>{entry.message}</span> : null}
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </div>
                    <div className="grid gap-2 rounded-md border p-2.5">
                        <p className="text-xs font-medium text-muted-foreground">Add an item to the board</p>
                        <div className="flex flex-wrap items-end gap-2">
                            <Field label="What to add" htmlFor="project-add-mode">
                                <select id="project-add-mode" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={addMode} onChange={(event) => setAddMode(event.target.value as 'existing' | 'draft')}>
                                    <option value="existing">Link an existing issue or PR</option>
                                    <option value="draft">Create a draft issue on the board</option>
                                </select>
                            </Field>
                            {addMode === 'existing' ? (
                                <>
                                    <Field label="Number" htmlFor="project-add-number"><Input id="project-add-number" className="w-28" inputMode="numeric" value={addNumber} onChange={(event) => setAddNumber(event.target.value)} placeholder="42" /></Field>
                                    <Field label="Kind" htmlFor="project-add-kind">
                                        <select id="project-add-kind" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={kind} onChange={(event) => setKind(event.target.value as 'issue' | 'pull_request')}>
                                            <option value="issue">Issue</option>
                                            <option value="pull_request">Pull request</option>
                                        </select>
                                    </Field>
                                </>
                            ) : (
                                <Field label="Draft title" htmlFor="project-add-title"><Input id="project-add-title" className="w-56" value={addTitle} onChange={(event) => setAddTitle(event.target.value)} maxLength={300} /></Field>
                            )}
                        </div>
                        {addMode === 'draft' ? <Textarea aria-label="Draft body" rows={2} value={addBody} onChange={(event) => setAddBody(event.target.value)} placeholder="Body (optional)" /> : null}
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                            <input type="checkbox" className="size-4" checked={addDefault} disabled={!fieldId || !current.ready} onChange={(event) => setAddDefault(event.target.checked)} />
                            Also set the selected field{fieldId ? ` (${field?.name ?? 'field'})` : ''}; pick a field and value above.
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                            <LoadingButton
                                size="sm"
                                loading={addItem.isPending}
                                disabled={!addReady}
                                onClick={() =>
                                    addItem.mutate({
                                        platform: PLATFORM,
                                        repositoryFullName: repository,
                                        projectId,
                                        ...(addMode === 'existing' ? { number: addNumberValue, kind } : { title: addTitle.trim(), ...(addBody.trim() ? { body: addBody.trim() } : {}) }),
                                        fieldDefaults: defaultsReady ? [{ fieldId, value: current.value as never }] : [],
                                    })
                                }
                            >
                                <PlusIcon />{addMode === 'draft' ? 'Create draft' : 'Add to board'}
                            </LoadingButton>
                            <span className="text-xs text-muted-foreground">Needs the App&apos;s Projects permission.</span>
                        </div>
                        {addItem.data && !addItem.data.ok ? <Notice tone="err" title="GitHub refused the item">{addItem.data.message}</Notice> : null}
                        {addItem.data?.notes.length ? <ul className="grid gap-0.5 text-xs text-muted-foreground">{addItem.data.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                    </div>
                    {field?.options.length ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            {field.options.map((option) => <Badge key={option.id} variant={option.id === optionId ? 'default' : 'outline'} className="font-normal">{option.name}</Badge>)}
                        </div>
                    ) : null}
                    <p className="text-xs text-muted-foreground">Boards, fields and values need the App&apos;s Projects permission, and every item must already be on the board. {projects.data.notes.join(' ')}</p>
                </>
            )}
            {write.data && !write.data.ok ? <Notice tone="err" title="GitHub refused the change">{write.data.message}</Notice> : null}
        </section>
    );
}
