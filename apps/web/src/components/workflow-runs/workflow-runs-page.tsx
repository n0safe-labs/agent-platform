import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ActivityIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, PauseIcon, PlayIcon, PlusIcon, RotateCcwIcon, RotateCwIcon, SkipForwardIcon, SquareIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, SwitchField, TextField, toast, type Tone } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { parseJsonObject } from '@/lib/studio';
import type { StartValue } from './start-form';
import { buildInputs, initialValues, startFields, valuesFromInputs } from './start-form';

interface RunFailure {
    kind: string;
    message: string;
    stepId?: string | null;
}

interface RunInstance {
    key: string;
    status: string;
    attempts: number;
    jobId: string | null;
    subRunId?: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
    failure?: RunFailure | null;
}

interface RunStep {
    id: string;
    kind: string;
    status: string;
    attempts: number;
    instances?: RunInstance[];
    startedAt?: string | null;
    finishedAt?: string | null;
    failure?: RunFailure | null;
}

interface RunView {
    id: string;
    runScope: string;
    status: string;
    workflow: { key: string; scope: string; version: number; name: string };
    steps: Record<string, RunStep>;
    artifacts?: Record<string, unknown>;
    failure: RunFailure | null;
    createdAt: string;
    updatedAt: string;
    startedAt: string;
    finishedAt: string | null;
}

const TONE: Record<string, Tone> = { succeeded: 'ok', failed: 'err', cancelled: 'plain', 'timed-out': 'err', running: 'info', paused: 'warn', 'waiting-approval': 'warn', 'waiting-gate': 'warn', compensating: 'warn' };

const stepTone = (status: string): Tone => TONE[status] ?? (status === 'awaiting-approval' ? 'warn' : 'plain');

/** A run can still be cancelled until it reaches a terminal status. */
const ACTIVE_STATUSES = new Set(['running', 'paused', 'waiting-approval', 'waiting-gate', 'compensating']);
const RUN_STATUSES = ['running', 'paused', 'waiting-approval', 'waiting-gate', 'compensating', 'succeeded', 'failed', 'cancelled', 'timed-out'];

const matches = (run: RunView, query: string): boolean => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [run.id, run.workflow.name, run.workflow.key, run.workflow.scope, run.runScope]
        .filter((value): value is string => typeof value === 'string')
        .some((value) => value.toLowerCase().includes(needle));
};

export function WorkflowRunsPage() {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [scope, setScope] = useState('global');
    const [key, setKey] = useState('');
    const [inputs, setInputs] = useState('{}');
    const [rawInputs, setRawInputs] = useState(false);
    const [values, setValues] = useState<Record<string, StartValue>>({});
    const [sourcePlugin, setSourcePlugin] = useState('github');
    const [repository, setRepository] = useState('');
    const [issueNumber, setIssueNumber] = useState('');
    const [issueTitle, setIssueTitle] = useState('');
    const [expanded, setExpanded] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState('all');
    const [scopeFilter, setScopeFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [selected, setSelected] = useState<string[]>([]);
    const [bulkError, setBulkError] = useState<string | null>(null);
    const [skipTarget, setSkipTarget] = useState<{ run: RunView; stepId: string } | null>(null);
    const [skipReason, setSkipReason] = useState('');
    const [duplicateTarget, setDuplicateTarget] = useState<RunView | null>(null);
    const [duplicateScope, setDuplicateScope] = useState('global');
    const [duplicateKey, setDuplicateKey] = useState('');
    const [duplicateName, setDuplicateName] = useState('');

    const runs = useQuery({ ...orpc.workflowRuns.list.queryOptions({ input: {} }), refetchInterval: 5000 });
    const documents = useQuery({ ...orpc.documents.list.queryOptions({ input: { kind: 'workflow' } }), enabled: open });
    const workflowDocuments = documents.data?.documents ?? [];
    const selectedDocument = workflowDocuments.find((document) => document.scope === scope && document.key === key);
    const fields = startFields(selectedDocument?.data);
    const refresh = () => void queryClient.invalidateQueries({ queryKey: orpc.workflowRuns.list.queryKey({ input: {} }) });

    const start = useMutation(
        orpc.workflowRuns.start.mutationOptions({
            onSuccess: (data) => {
                toast.success('Workflow started');
                setOpen(false);
                refresh();
                const created = data.run as unknown as RunView;
                void queryClient.invalidateQueries({ queryKey: orpc.workflowRuns.get.queryKey({ input: { runScope: created.runScope, runId: created.id } }) });
            },
            onError: (failure) => { setError(failure.message); toast.error(failure.message); },
        }),
    );
    const action = useMutation({
        mutationFn: async ({ kind, run, reason, stepId }: { kind: 'pause' | 'resume' | 'tick' | 'cancel' | 'retry' | 'retryStep' | 'skipStep'; run: RunView; reason?: string; stepId?: string }) => {
            const base = { runScope: run.runScope, runId: run.id };
            if (kind === 'pause') return await orpc.workflowRuns.pause.call({ ...base, reason });
            if (kind === 'resume') return await orpc.workflowRuns.resume.call(base);
            if (kind === 'cancel') return await orpc.workflowRuns.cancel.call({ ...base, reason });
            if (kind === 'retry') return await orpc.workflowRuns.retry.call(base);
            if (kind === 'retryStep') return await orpc.workflowRuns.retryStep.call({ ...base, stepId: stepId ?? '' });
            if (kind === 'skipStep') return await orpc.workflowRuns.skipStep.call({ ...base, stepId: stepId ?? '', reason });
            return await orpc.workflowRuns.tick.call(base);
        },
        onSuccess: (_data, variables) => {
            if (variables.kind === 'retryStep') toast.success(`Retrying step ${variables.stepId}`);
            if (variables.kind === 'skipStep') toast.success(`Skipped step ${variables.stepId}`);
            refresh();
        },
        onError: (failure) => toast.error(failure.message),
    });
    const duplicate = useMutation(
        orpc.workflowRuns.duplicate.mutationOptions({
            onSuccess: (data) => {
                toast.success(`Workflow copied to ${data.workflow.scope} · ${data.workflow.key} v${data.workflow.version}`);
                setDuplicateTarget(null);
                void queryClient.invalidateQueries({ queryKey: orpc.documents.list.queryKey({ input: { kind: 'workflow' } }) });
            },
            onError: (failure) => toast.error(failure.message),
        }),
    );
    /** Sequentially cancels the selection: one failure must not hide the runs that did stop. */
    const bulkCancel = useMutation({
        mutationFn: async (targets: RunView[]) => {
            const failures: string[] = [];
            for (const target of targets) {
                try {
                    await orpc.workflowRuns.cancel.call({ runScope: target.runScope, runId: target.id, reason: 'Bulk cancelled from the dashboard' });
                } catch (failure) {
                    failures.push(`${target.id}: ${failure instanceof Error ? failure.message : String(failure)}`);
                }
            }
            return { failures, total: targets.length };
        },
        onSuccess: ({ failures, total }) => {
            refresh();
            setSelected([]);
            if (failures.length) {
                setBulkError(`Cancelled ${total - failures.length} of ${total}. ${failures.join('; ')}`);
                toast.error(`${failures.length} of ${total} runs could not be cancelled`);
            } else {
                setBulkError(null);
                toast.success(`Cancelled ${total} run${total === 1 ? '' : 's'}`);
            }
        },
    });

    const submit = () => {
        setError(null);
        let parsed: Record<string, unknown> = {};
        if (rawInputs) {
            try {
                parsed = inputs.trim() ? JSON.parse(inputs) : {};
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Inputs must be a JSON object');
            } catch (failure) {
                setError(failure instanceof Error ? failure.message : 'Inputs must be valid JSON');
                return;
            }
        } else {
            const built = buildInputs(fields, values);
            if (built.errors.length) {
                setError(built.errors.join(' '));
                return;
            }
            parsed = built.inputs;
        }
        const number = issueNumber.trim() ? Number(issueNumber) : null;
        start.mutate({
            workflow: { scope, key },
            inputs: parsed,
            source: repository.trim() ? { sourcePlugin, repositoryFullName: repository.trim(), codePlugin: sourcePlugin, issueNumber: number, issueTitle: issueTitle.trim() || null, role: 'issue_solver' } : null,
            runScope: scope,
        });
    };

    const chooseDocument = (selection: string) => {
        const [nextScope, nextKey] = selection.split('\u0000');
        const resolvedScope = nextScope || 'global';
        const resolvedKey = nextKey || '';
        setScope(resolvedScope);
        setKey(resolvedKey);
        const document = workflowDocuments.find((entry) => entry.scope === resolvedScope && entry.key === resolvedKey);
        setValues(initialValues(startFields(document?.data)));
    };

    const toggleRawInputs = () => {
        if (!rawInputs) {
            setInputs(JSON.stringify(buildInputs(fields, values).inputs, null, 2));
        } else {
            const parsed = parseJsonObject(inputs);
            if (!parsed.ok) {
                setError(parsed.error);
                return;
            }
            setValues(valuesFromInputs(fields, parsed.value));
        }
        setError(null);
        setRawInputs(!rawInputs);
    };

    const list = (runs.data?.runs ?? []) as unknown as RunView[];
    const scopes = [...new Set(list.map((run) => run.runScope))].sort();
    const filtered = list.filter(
        (run) =>
            (statusFilter === 'all' || run.status === statusFilter) &&
            (scopeFilter === 'all' || run.runScope === scopeFilter) &&
            matches(run, search),
    );
    const activeVisible = filtered.filter((run) => ACTIVE_STATUSES.has(run.status));
    const activeSelected = list.filter((run) => selected.includes(run.id) && ACTIVE_STATUSES.has(run.status));
    const allVisibleSelected = activeVisible.length > 0 && activeVisible.every((run) => selected.includes(run.id));

    const toggleSelected = (runId: string, on: boolean) =>
        setSelected(on ? [...new Set([...selected, runId])] : selected.filter((id) => id !== runId));
    const toggleAllVisible = () => {
        const ids = activeVisible.map((run) => run.id);
        setSelected(allVisibleSelected ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])]);
    };
    const openSkip = (run: RunView, stepId: string) => {
        setSkipTarget({ run, stepId });
        setSkipReason('');
    };
    const confirmSkip = () => {
        if (!skipTarget) return;
        action.mutate({ kind: 'skipStep', run: skipTarget.run, stepId: skipTarget.stepId, reason: skipReason.trim() || undefined });
        setSkipTarget(null);
    };
    const openDuplicate = (run: RunView) => {
        setDuplicateTarget(run);
        setDuplicateScope(run.workflow.scope);
        setDuplicateKey(`${run.workflow.key}-copy`);
        setDuplicateName(`${run.workflow.name || run.workflow.key} (copy)`);
    };
    const confirmDuplicate = () => {
        if (!duplicateTarget) return;
        duplicate.mutate({
            runScope: duplicateTarget.runScope,
            runId: duplicateTarget.id,
            scope: duplicateScope.trim() || 'global',
            key: duplicateKey.trim(),
            name: duplicateName.trim() || undefined,
        });
    };

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Workflow runs"
                description="Durable workflow instances: steps, gates, child jobs and approvals. The runner advances them in the background."
                actions={<Button onClick={() => setOpen(true)}><PlusIcon />Start a workflow</Button>}
            />
            {runs.isError ? <Notice tone="err" title="Could not load workflow runs">{runs.error.message}</Notice> : null}
            {bulkError ? <Notice tone="warn" title="Some runs could not be cancelled">{bulkError}</Notice> : null}
            {!runs.isLoading && !list.length ? (
                <EmptyState icon={<ActivityIcon />} title="No workflow run yet" action={<Button onClick={() => setOpen(true)}>Start a workflow</Button>}>
                    Create a workflow in <Link to="/playbooks" className="underline underline-offset-4">Studio</Link>, then run it here.
                </EmptyState>
            ) : (
                <div className="grid gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <Input className="h-9 w-full max-w-xs" placeholder="Search id, name or key" aria-label="Search workflow runs" value={search} onChange={(event) => setSearch(event.target.value)} />
                        <select aria-label="Filter by status" className="h-9 rounded-md border bg-background px-2 text-sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                            <option value="all">All statuses</option>
                            {RUN_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                        </select>
                        <select aria-label="Filter by scope" className="h-9 rounded-md border bg-background px-2 text-sm" value={scopeFilter} onChange={(event) => setScopeFilter(event.target.value)}>
                            <option value="all">All scopes</option>
                            {scopes.map((scope) => <option key={scope} value={scope}>{scope}</option>)}
                        </select>
                        <span className="text-xs text-muted-foreground">{filtered.length} of {list.length}</span>
                        <div className="ml-auto flex flex-wrap items-center gap-2">
                            {activeVisible.length ? <Button size="xs" variant="ghost" onClick={toggleAllVisible}>{allVisibleSelected ? 'Clear selection' : 'Select all active'}</Button> : null}
                            {activeSelected.length ? (
                                <ConfirmDialog
                                    title={`Cancel ${activeSelected.length} run${activeSelected.length === 1 ? '' : 's'}?`}
                                    description="Each selected run and its child jobs are cancelled. Runs that already finished are skipped."
                                    confirmLabel="Cancel runs"
                                    destructive
                                    onConfirm={() => bulkCancel.mutate(activeSelected)}
                                >
                                    <Button size="xs" variant="ghost" className="text-destructive" disabled={bulkCancel.isPending}><SquareIcon />Cancel selected ({activeSelected.length})</Button>
                                </ConfirmDialog>
                            ) : null}
                        </div>
                    </div>
                    {!filtered.length ? <p className="py-6 text-center text-sm text-muted-foreground">No run matches these filters.</p> : null}
                    {filtered.map((run) => {
                        const steps = Object.values(run.steps ?? {});
                        const done = steps.filter((step) => ['succeeded', 'skipped'].includes(step.status)).length;
                        return (
                            <Card key={run.id}>
                                <CardHeader>
                                    <div className="flex flex-wrap items-start gap-2">
                                        {ACTIVE_STATUSES.has(run.status) ? (
                                            <Checkbox className="mt-1" aria-label={`Select run ${run.id}`} checked={selected.includes(run.id)} onCheckedChange={(on) => toggleSelected(run.id, on === true)} />
                                        ) : null}
                                        <div className="min-w-0 flex-1">
                                            <CardTitle className="truncate">{run.workflow.name || run.workflow.key}</CardTitle>
                                            <CardDescription>{run.workflow.scope} · document v{run.workflow.version} · {relativeTime(run.updatedAt)}</CardDescription>
                                        </div>
                                        <StatusBadge tone={TONE[run.status] ?? 'plain'} pulse={run.status === 'running'}>{run.status}</StatusBadge>
                                    </div>
                                </CardHeader>
                                <CardContent className="grid gap-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="text-sm text-muted-foreground">{done} of {steps.length} steps done{run.failure ? ` · ${run.failure.kind}: ${run.failure.message}` : ''}</p>
                                        <Button size="xs" variant="ghost" aria-expanded={expanded === run.id} onClick={() => setExpanded(expanded === run.id ? null : run.id)}>
                                            {expanded === run.id ? <ChevronDownIcon /> : <ChevronRightIcon />}Details
                                        </Button>
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {steps.map((step) => (
                                            <Badge key={step.id} variant={step.status === 'failed' ? 'destructive' : step.status === 'running' ? 'default' : 'secondary'} className="font-normal">{step.id} · {step.status}</Badge>
                                        ))}
                                    </div>
                                    {expanded === run.id ? (
                                        <RunDetails
                                            run={run}
                                            busy={action.isPending}
                                            onRetryStep={(stepId) => action.mutate({ kind: 'retryStep', run, stepId })}
                                            onSkipStep={(stepId) => openSkip(run, stepId)}
                                        />
                                    ) : null}
                                    <div className="flex flex-wrap gap-2">
                                        <Button size="xs" variant="outline" onClick={() => action.mutate({ kind: 'tick', run })} disabled={action.isPending}><RotateCwIcon />Advance</Button>
                                        {['failed', 'timed-out'].includes(run.status) ? <Button size="xs" variant="outline" onClick={() => action.mutate({ kind: 'retry', run })} disabled={action.isPending}><RotateCcwIcon />Retry</Button> : null}
                                        {run.status === 'paused' ? <Button size="xs" variant="outline" onClick={() => action.mutate({ kind: 'resume', run })} disabled={action.isPending}><PlayIcon />Resume</Button> : ['running', 'waiting-approval', 'waiting-gate'].includes(run.status) ? <Button size="xs" variant="outline" onClick={() => action.mutate({ kind: 'pause', run })} disabled={action.isPending}><PauseIcon />Pause</Button> : null}
                                        <Button size="xs" variant="ghost" onClick={() => openDuplicate(run)} disabled={duplicate.isPending}><CopyIcon />Duplicate</Button>
                                        {!['succeeded', 'failed', 'cancelled', 'timed-out'].includes(run.status) ? <Button size="xs" variant="ghost" className="text-destructive" onClick={() => action.mutate({ kind: 'cancel', run, reason: 'Cancelled from the dashboard' })} disabled={action.isPending}><SquareIcon />Cancel</Button> : null}
                                    </div>
                                </CardContent>
                            </Card>
                        );
                    })}
                </div>
            )}

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Start a workflow</DialogTitle>
                        <DialogDescription>The run pins this workflow document version; later edits do not change it.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Workflow document" htmlFor="workflow-key" hint="Only documents that pass validation can start.">
                            <select id="workflow-key" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={`${scope}\u0000${key}`} onChange={(event) => chooseDocument(event.target.value)}>
                                <option value={'\u0000'}>Choose a workflow…</option>
                                {workflowDocuments.map((document) => <option key={`${document.scope}:${document.key}`} value={`${document.scope}\u0000${document.key}`}>{document.scope} · {document.key} v{document.version}</option>)}
                            </select>
                        </Field>
                        <section className="grid gap-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-medium">Inputs</p>
                                {key ? (
                                    <Button type="button" size="xs" variant="ghost" onClick={toggleRawInputs}>{rawInputs ? 'Use the form' : 'Edit as JSON'}</Button>
                                ) : null}
                            </div>
                            {key && !rawInputs ? (
                                fields.length ? fields.map((field) => {
                                    if (field.type === 'boolean') {
                                        return <SwitchField key={field.key} label={field.label} hint={field.description || undefined} checked={values[field.key] === true} onChange={(on) => setValues({ ...values, [field.key]: on })} />;
                                    }
                                    if (field.type === 'enum') {
                                        return (
                                            <SelectField
                                                key={field.key}
                                                label={field.label}
                                                hint={field.description || (field.required ? 'Required' : undefined)}
                                                value={typeof values[field.key] === 'string' ? values[field.key] as string : ''}
                                                options={field.options.map((option) => ({ value: option, label: option }))}
                                                onChange={(value) => setValues({ ...values, [field.key]: value })}
                                            />
                                        );
                                    }
                                    return (
                                        <TextField
                                            key={field.key}
                                            label={field.label}
                                            hint={field.description || (field.required ? 'Required' : field.type === 'array' || field.type === 'object' ? 'JSON value' : undefined)}
                                            type={field.type === 'number' ? 'number' : 'text'}
                                            value={typeof values[field.key] === 'string' ? values[field.key] as string : ''}
                                            placeholder={field.type === 'array' ? '["a", "b"]' : field.type === 'object' ? '{"key": "value"}' : undefined}
                                            onChange={(value) => setValues({ ...values, [field.key]: value })}
                                        />
                                    );
                                }) : <p className="text-sm text-muted-foreground">This workflow declares no inputs.</p>
                            ) : (
                                <Field label="Inputs (JSON)" htmlFor="workflow-inputs" hint={key ? 'Escape hatch: the typed form is bypassed.' : 'Pick a workflow to get a typed form.'}>
                                    <Textarea id="workflow-inputs" rows={4} value={inputs} onChange={(event) => setInputs(event.target.value)} className="font-mono text-xs" />
                                </Field>
                            )}
                        </section>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label="Source platform" htmlFor="workflow-platform"><Input id="workflow-platform" value={sourcePlugin} onChange={(event) => setSourcePlugin(event.target.value)} /></Field>
                            <Field label="Repository" htmlFor="workflow-repository" hint="Required when a step starts an agent job."><Input id="workflow-repository" value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="acme/shop" /></Field>
                            <Field label="Issue number" htmlFor="workflow-issue"><Input id="workflow-issue" type="number" value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} /></Field>
                            <Field label="Issue title" htmlFor="workflow-title"><Input id="workflow-title" value={issueTitle} onChange={(event) => setIssueTitle(event.target.value)} /></Field>
                        </div>
                        {error ? <Notice tone="err" title="Could not start">{error}</Notice> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <LoadingButton loading={start.isPending} disabled={!key} onClick={submit}>Start</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={Boolean(skipTarget)} onOpenChange={(next) => { if (!next) setSkipTarget(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Skip step “{skipTarget?.stepId}”?</DialogTitle>
                        <DialogDescription>The step is recorded as skipped with your reason, and steps that depend on it do not run. The failed work is not undone.</DialogDescription>
                    </DialogHeader>
                    <Field label="Reason" htmlFor="skip-step-reason" hint="Kept in the run history and shown to the next reader.">
                        <Textarea id="skip-step-reason" rows={3} value={skipReason} onChange={(event) => setSkipReason(event.target.value)} placeholder="Why can this step be left out?" />
                    </Field>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setSkipTarget(null)}>Cancel</Button>
                        <Button onClick={confirmSkip}>Skip step</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={Boolean(duplicateTarget)} onOpenChange={(next) => { if (!next) setDuplicateTarget(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Duplicate “{duplicateTarget?.workflow.name || duplicateTarget?.workflow.key}”</DialogTitle>
                        <DialogDescription>A new workflow document is created from the spec this run pinned, not from the latest edits.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-3">
                        <Field label="Scope" htmlFor="duplicate-scope"><Input id="duplicate-scope" value={duplicateScope} onChange={(event) => setDuplicateScope(event.target.value)} /></Field>
                        <Field label="Key" htmlFor="duplicate-key" hint="Must be new in that scope."><Input id="duplicate-key" value={duplicateKey} onChange={(event) => setDuplicateKey(event.target.value)} /></Field>
                        <Field label="Name" htmlFor="duplicate-name"><Input id="duplicate-name" value={duplicateName} onChange={(event) => setDuplicateName(event.target.value)} /></Field>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setDuplicateTarget(null)}>Cancel</Button>
                        <LoadingButton loading={duplicate.isPending} disabled={!duplicateKey.trim()} onClick={confirmDuplicate}>Create copy</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

/** Per-step detail for one run: status, attempts, child jobs, declared artifacts and timings. */
function RunDetails({ run, busy, onRetryStep, onSkipStep }: { run: RunView; busy?: boolean; onRetryStep: (stepId: string) => void; onSkipStep: (stepId: string) => void }) {
    const steps = Object.values(run.steps ?? {});
    const artifacts = Object.entries(run.artifacts ?? {});
    return (
        <div className="grid gap-3 rounded-md border p-3">
            <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
                <span>Run <span className="font-mono">{run.id}</span></span>
                <span>Started {relativeTime(run.startedAt)} · {run.finishedAt ? `finished ${relativeTime(run.finishedAt)}` : 'not finished'}</span>
            </div>
            {run.failure ? (
                <Notice tone="err" title={`Failure: ${run.failure.kind}${run.failure.stepId ? ` (${run.failure.stepId})` : ''}`}>{run.failure.message}</Notice>
            ) : null}
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Step</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Attempts</TableHead>
                        <TableHead>Started</TableHead>
                        <TableHead>Finished</TableHead>
                        <TableHead>Failure</TableHead>
                        <TableHead>Instances</TableHead>
                        <TableHead>Actions</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {steps.map((step) => (
                        <TableRow key={step.id} className="align-top">
                            <TableCell className="font-medium">
                                {step.id}
                                <span className="block text-xs font-normal text-muted-foreground">{step.kind}</span>
                            </TableCell>
                            <TableCell><StatusBadge tone={stepTone(step.status)}>{step.status}</StatusBadge></TableCell>
                            <TableCell className="tabular-nums">{step.attempts}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{relativeTime(step.startedAt)}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{relativeTime(step.finishedAt)}</TableCell>
                            <TableCell className="max-w-56 text-xs text-muted-foreground">{step.failure ? `${step.failure.kind}: ${step.failure.message}` : '—'}</TableCell>
                            <TableCell>
                                <div className="grid gap-1 text-xs">
                                    {(step.instances ?? []).map((instance) => (
                                        <div key={instance.key} className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-mono">{instance.key}</span>
                                            <Badge variant="secondary" className="font-normal">{instance.status}</Badge>
                                            <span className="text-muted-foreground">{instance.attempts} attempt{instance.attempts === 1 ? '' : 's'}</span>
                                            {instance.jobId ? <Button asChild size="xs" variant="ghost" className="h-5 px-1"><Link to="/jobs/$jobId" params={{ jobId: instance.jobId }}>job</Link></Button> : null}
                                            {instance.subRunId ? <span className="font-mono text-muted-foreground">{instance.subRunId.slice(0, 12)}</span> : null}
                                        </div>
                                    ))}
                                    {!(step.instances ?? []).length ? <span className="text-muted-foreground">—</span> : null}
                                </div>
                            </TableCell>
                            <TableCell>
                                {step.status === 'failed' || step.status === 'cancelled' ? (
                                    <div className="flex flex-col items-start gap-1">
                                        <Button size="xs" variant="outline" disabled={busy} onClick={() => onRetryStep(step.id)}><RotateCcwIcon />Retry</Button>
                                        {step.status === 'failed' ? <Button size="xs" variant="ghost" disabled={busy} onClick={() => onSkipStep(step.id)}><SkipForwardIcon />Skip</Button> : null}
                                    </div>
                                ) : <span className="text-xs text-muted-foreground">—</span>}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            <div className="grid gap-1 text-xs">
                <span className="font-medium">Artifacts</span>
                {artifacts.length ? (
                    <div className="flex flex-wrap gap-1.5">
                        {artifacts.map(([key, value]) => (
                            <Badge key={key} variant="secondary" className="max-w-full font-mono font-normal"><span className="truncate">{key} = {JSON.stringify(value)}</span></Badge>
                        ))}
                    </div>
                ) : <span className="text-muted-foreground">None declared or produced yet.</span>}
            </div>
            <RunTimeline run={run} />
        </div>
    );
}

interface RunEvent {
    seq: number;
    type: string;
    message: string;
    stepId: string | null;
    at: string;
}

/** The run's own bounded event log: the same lines the runner appends, newest last. */
function RunTimeline({ run }: { run: RunView }) {
    const events = useQuery({ ...orpc.workflowRuns.events.queryOptions({ input: { runScope: run.runScope, runId: run.id } }), refetchInterval: 5000 });
    const list = (events.data?.events ?? []) as RunEvent[];
    return (
        <section className="grid gap-2" aria-label="Run event timeline">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium">Event timeline</span>
                <span className="text-xs text-muted-foreground">{list.length} event{list.length === 1 ? '' : 's'}{events.data?.hasMore ? ' · newest page' : ''}</span>
            </div>
            {events.isError ? <Notice tone="err" title="Could not load the events">{events.error.message}</Notice> : null}
            {!list.length && !events.isLoading ? <p className="text-xs text-muted-foreground">No event recorded yet.</p> : null}
            <ol className="grid max-h-72 gap-1 overflow-y-auto">
                {list.map((event) => (
                    <li key={event.seq} className="flex flex-wrap items-baseline gap-2 rounded-md border px-2 py-1.5 text-xs">
                        <span className="font-mono text-muted-foreground">#{event.seq}</span>
                        <span className="whitespace-nowrap text-muted-foreground">{relativeTime(event.at)}</span>
                        <Badge variant="outline" className="font-mono font-normal">{event.type}</Badge>
                        <span className="min-w-0 flex-1 break-words">{event.message}</span>
                        {event.stepId ? <span className="font-mono text-muted-foreground">({event.stepId})</span> : null}
                    </li>
                ))}
            </ol>
        </section>
    );
}
