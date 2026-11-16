import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecksIcon, PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import type { RunbookInput, RunbookView } from '@agent-platform/api-contracts/modules/runbooks';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, LoadingButton, PageHeader, toast } from '@/components/app/kit';
import { PageError, PageLoading } from '@/components/app/states';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { fetchRunbooks, removeRunbook, runRunbook, saveRunbook } from '@/components/audit/api';

/** Runbooks: stored executable instructions. A run needs its required variables and an explicit confirmation. */
export function RunbooksPage() {
    const [scope, setScope] = useState('');
    const [selected, setSelected] = useState<string | null>(null);
    const query = useQuery({ queryKey: ['runbooks', scope], queryFn: () => fetchRunbooks(scope.trim() || undefined) });
    const runbooks = query.data?.runbooks ?? [];
    const current = runbooks.find((runbook) => `${runbook.scope}:${runbook.key}` === selected) ?? runbooks[0] ?? null;

    return (
        <div className="grid gap-6">
            <PageHeader title="Runbooks" description="Executable runbooks with required variables. A run is confirmed first and starts one supervised job through the normal policy." />
            <div className="flex flex-wrap items-end gap-2">
                <Field label="Scope" hint="Empty lists every scope" className="min-w-64 flex-1">
                    <Input value={scope} placeholder="github:acme/app" onChange={(event) => setScope(event.target.value)} />
                </Field>
                <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}>
                    Refresh
                </Button>
            </div>
            {query.isLoading ? (
                <PageLoading rows={4} />
            ) : query.isError ? (
                <PageError title="Runbooks are unavailable" error={query.error} onRetry={() => void query.refetch()} />
            ) : (
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                    <div className="grid content-start gap-3">
                        {runbooks.length ? (
                            runbooks.map((runbook) => (
                                <button
                                    key={`${runbook.scope}:${runbook.key}`}
                                    type="button"
                                    onClick={() => setSelected(`${runbook.scope}:${runbook.key}`)}
                                    className={cn(
                                        'rounded-md border p-3 text-left transition-colors hover:border-primary',
                                        current && `${current.scope}:${current.key}` === `${runbook.scope}:${runbook.key}` && 'border-primary',
                                    )}
                                >
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-medium">{runbook.name}</span>
                                        <Badge variant="outline">{runbook.mode}</Badge>
                                        <Badge variant="secondary">v{runbook.version}</Badge>
                                    </div>
                                    <p className="text-xs text-muted-foreground">
                                        {runbook.scope} · {runbook.variables.filter((variable) => variable.required).length} required variable
                                        {runbook.variables.filter((variable) => variable.required).length === 1 ? '' : 's'}
                                    </p>
                                </button>
                            ))
                        ) : (
                            <EmptyState icon={<ListChecksIcon />} title="No runbooks">
                                {query.data?.problems.length ? <p className="text-xs text-destructive">{query.data.problems.join('; ')}</p> : null}
                                Stored runbooks appear here. An administrator can add one below.
                            </EmptyState>
                        )}
                        {query.data?.problems.length ? <p className="text-xs text-destructive">{query.data.problems.join('; ')}</p> : null}
                    </div>
                    {current ? <RunbookRunner key={`${current.scope}:${current.key}`} runbook={current} onRemoved={() => void query.refetch()} /> : null}
                </div>
            )}
            <NewRunbookForm defaultScope={scope.trim()} onSaved={() => void query.refetch()} />
        </div>
    );
}

function RunbookRunner({ runbook, onRemoved }: { runbook: RunbookView; onRemoved: () => void }) {
    const [values, setValues] = useState<Record<string, string>>({});
    const [confirmed, setConfirmed] = useState(false);
    const [ack, setAck] = useState<{ jobId: string; rendered: string } | null>(null);
    const run = useMutation({
        mutationFn: () => runRunbook({ key: runbook.key, scope: runbook.scope, variables: values, confirmed }),
        onSuccess: (result) => {
            setAck(result);
            setConfirmed(false);
            toast.success(result.created ? 'Runbook started' : 'Runbook already running for this minute; reused its job');
        },
        onError: (error) => toast.error(error.message),
    });
    const missing = runbook.variables.filter((variable) => variable.required && !(values[variable.key] ?? '').trim() && !(variable.default ?? '').trim());
    const canRun = confirmed && missing.length === 0 && !run.isPending;

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2">
                <div>
                    <CardTitle>{runbook.name}</CardTitle>
                    <p className="text-xs text-muted-foreground">
                        {runbook.description || `${runbook.mode} job in ${runbook.scope}`}
                    </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => void removeRunbook(runbook.key, runbook.scope).then(onRemoved).catch((error: Error) => toast.error(error.message))}>
                    <Trash2Icon /> Remove
                </Button>
            </CardHeader>
            <CardContent className="grid gap-3">
                <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{runbook.instruction}</pre>
                {runbook.variables.map((variable) => (
                    <Field
                        key={variable.key}
                        label={variable.label}
                        hint={[variable.help, variable.required ? 'required' : null, variable.default ? `default: ${variable.default}` : null].filter(Boolean).join(' · ') || undefined}
                    >
                        {variable.type === 'multiline' ? (
                            <Textarea rows={3} value={values[variable.key] ?? ''} placeholder={variable.default ?? ''} onChange={(event) => setValues({ ...values, [variable.key]: event.target.value })} />
                        ) : (
                            <Input value={values[variable.key] ?? ''} placeholder={variable.default ?? ''} onChange={(event) => setValues({ ...values, [variable.key]: event.target.value })} />
                        )}
                    </Field>
                ))}
                {missing.length ? <p className="text-xs text-destructive">Still required: {missing.map((variable) => variable.label).join(', ')}</p> : null}
                <label className="flex items-start gap-2 text-sm">
                    <Checkbox checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} aria-label="Confirm the runbook" />
                    <span>{runbook.confirmText || `I have read “${runbook.name}” and want to start it as a ${runbook.mode} job in ${runbook.scope}.`}</span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                    <LoadingButton loading={run.isPending} disabled={!canRun} onClick={() => run.mutate()}>
                        <PlayIcon /> Confirm and run
                    </LoadingButton>
                    {ack ? (
                        <span className="text-xs text-muted-foreground" role="status">
                            Started job <a className="underline" href={`/jobs/${ack.jobId}`}>{ack.jobId.slice(0, 8)}</a>. The agent reads the rendered instruction now.
                        </span>
                    ) : null}
                </div>
                {ack ? <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{ack.rendered}</pre> : null}
            </CardContent>
        </Card>
    );
}

function NewRunbookForm({ defaultScope, onSaved }: { defaultScope: string; onSaved: () => void }) {
    const { isAdmin } = useAuth();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState({ key: '', name: '', scope: defaultScope, mode: 'investigate' as RunbookInput['mode'], instruction: '', required: '', confirmText: '' });
    const variables = useMemo(
        () => draft.required.split(',').map((key) => key.trim()).filter(Boolean).map((key) => ({ key, label: key.replace(/_/g, ' '), type: 'text' as const, required: true, default: null, options: [], help: '' })),
        [draft.required],
    );
    const save = useMutation({
        mutationFn: () => saveRunbook({ ...draft, scope: draft.scope.trim(), description: '', variables }),
        onSuccess: () => {
            toast.success('Runbook saved');
            setOpen(false);
            setDraft({ ...draft, key: '', name: '', instruction: '', required: '' });
            onSaved();
        },
        onError: (error) => toast.error(error.message),
    });
    if (!isAdmin) return null;

    return (
        <Card>
            <CardHeader className="flex flex-row items-baseline justify-between gap-2">
                <CardTitle>Write a runbook</CardTitle>
                <Button variant="outline" size="sm" onClick={() => setOpen(!open)}>
                    <PlusIcon /> {open ? 'Close' : 'New'}
                </Button>
            </CardHeader>
            {open ? (
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Name">
                            <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                        </Field>
                        <Field label="Key" hint="lower-case letters, numbers and dashes">
                            <Input value={draft.key} onChange={(event) => setDraft({ ...draft, key: event.target.value.toLowerCase() })} />
                        </Field>
                        <Field label="Scope">
                            <Input value={draft.scope} placeholder="github:acme/app" onChange={(event) => setDraft({ ...draft, scope: event.target.value })} />
                        </Field>
                        <Field label="Mode">
                            <select className="h-9 rounded-md border bg-background px-3 text-sm" value={draft.mode} onChange={(event) => setDraft({ ...draft, mode: event.target.value as RunbookInput['mode'] })}>
                                <option value="investigate">Investigate</option>
                                <option value="review">Review</option>
                                <option value="test">Test</option>
                            </select>
                        </Field>
                    </div>
                    <Field label="Instruction" hint="Use {{key}} placeholders for the required variables">
                        <Textarea rows={6} value={draft.instruction} onChange={(event) => setDraft({ ...draft, instruction: event.target.value })} />
                    </Field>
                    <Field label="Required variables" hint="Comma-separated keys, e.g. service, region">
                        <Input value={draft.required} onChange={(event) => setDraft({ ...draft, required: event.target.value })} />
                    </Field>
                    <Field label="Confirmation" hint="Shown before a run starts">
                        <Input value={draft.confirmText} onChange={(event) => setDraft({ ...draft, confirmText: event.target.value })} />
                    </Field>
                    <LoadingButton loading={save.isPending} onClick={() => save.mutate()} disabled={!draft.key || !draft.name || !draft.scope || !draft.instruction}>
                        Save runbook
                    </LoadingButton>
                </CardContent>
            ) : null}
        </Card>
    );
}
