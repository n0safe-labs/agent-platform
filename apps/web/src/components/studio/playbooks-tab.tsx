/** The playbooks that were already part of the platform, kept intact inside the studio. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { BookOpenIcon, CopyIcon, PencilIcon, PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { invalidateRouters, orpc } from '@/lib/api';
import { MODE_LABEL, VARIABLE_TYPES, cleanValues, draftOf, draftProblem, draftToInput, emptyVariable, initialValues, moveItem, newDraft, parseOptions, valueErrors } from '@/lib/playbooks';
import type { PlaybookDraft, VariableType } from '@/lib/playbooks';
import type { PlaybookView } from '@agent-platform/api-contracts';

function PlaybookEditor({ draft: initial, scope, onClose, onSave, saving }: { draft: PlaybookDraft; scope: string; onClose: () => void; onSave: (draft: PlaybookDraft) => void; saving: boolean }) {
    const [draft, setDraft] = useState<PlaybookDraft>(() => ({ ...initial, scope: initial.id ? initial.scope : scope, variables: initial.variables.map((variable) => ({ ...variable, options: [...variable.options] })) }));
    const [problem, setProblem] = useState('');
    const set = (patch: Partial<PlaybookDraft>) => { setDraft((current) => ({ ...current, ...patch })); setProblem(''); };
    const setVariable = (index: number, patch: Partial<PlaybookDraft['variables'][number]>) => set({ variables: draft.variables.map((variable, at) => at === index ? { ...variable, ...patch } : variable) });
    const problemNow = draftProblem(draft);
    const targetOptions = draft.variables.filter((variable) => variable.type === 'repository' || variable.type === 'pull_request').map((variable) => ({ value: variable.key, label: variable.label }));
    const environmentOptions = draft.variables.filter((variable) => variable.type === 'environment').map((variable) => ({ value: variable.key, label: variable.label }));

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{draft.id ? 'Edit playbook' : 'New playbook'}</DialogTitle>
                    <DialogDescription>Anyone who may start work can run it; only administrators write one.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    {problem ? <Notice tone="err" title="Not ready">{problem}</Notice> : null}
                    <div className="grid gap-3 sm:grid-cols-2">
                        <TextField label="Name" value={draft.name} onChange={(value) => set({ name: value })} />
                        <TextField label="Category" value={draft.category} onChange={(value) => set({ category: value })} />
                        <TextField label="Description" value={draft.description} onChange={(value) => set({ description: value })} />
                        <SelectField label="Mode" value={draft.mode} options={Object.entries(MODE_LABEL).map(([value, label]) => ({ value, label }))} onChange={(value) => { if (value) set({ mode: value as PlaybookDraft['mode'] }); }} />
                    </div>
                    <Field label="Instruction" hint="Use {{variables}}; every key must be declared below.">
                        <Textarea value={draft.instruction} rows={8} className="min-h-40 resize-y font-mono text-xs" onChange={(event) => set({ instruction: event.target.value })} />
                    </Field>
                    <div className="grid gap-2">
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium">Variables</p>
                            <Button size="sm" variant="outline" onClick={() => set({ variables: [...draft.variables, emptyVariable(draft.variables.map((variable) => variable.key))] })}><PlusIcon /> Add variable</Button>
                        </div>
                        {!draft.variables.length ? <p className="text-sm text-muted-foreground">No variables: the playbook asks nothing when it runs.</p> : null}
                        {draft.variables.map((variable, index) => (
                            <div key={`${variable.key}-${index}`} className="grid gap-2 rounded-md border p-3">
                                <div className="grid gap-2 sm:grid-cols-2">
                                    <TextField label="Key" value={variable.key} onChange={(value) => setVariable(index, { key: value })} />
                                    <TextField label="Label" value={variable.label} onChange={(value) => setVariable(index, { label: value })} />
                                    <SelectField label="Type" value={variable.type} options={VARIABLE_TYPES.map((type) => ({ value: type.value, label: type.label }))} onChange={(value) => { if (value) setVariable(index, { type: value as VariableType }); }} />
                                    <TextField label="Default" value={variable.default ?? ''} onChange={(value) => setVariable(index, { default: value || null })} />
                                </div>
                                {variable.type === 'select' ? <TextField label="Options" value={variable.options.join(', ')} hint="Comma-separated." onChange={(value) => setVariable(index, { options: parseOptions(value) })} /> : null}
                                <div className="flex flex-wrap items-center gap-3">
                                    <SwitchField label="Required" checked={variable.required} onChange={(required) => setVariable(index, { required })} />
                                    <div className="ml-auto flex gap-1">
                                        <Button size="sm" variant="ghost" disabled={index === 0} aria-label="Move up" onClick={() => set({ variables: moveItem(draft.variables, index, index - 1) })}>↑</Button>
                                        <Button size="sm" variant="ghost" disabled={index === draft.variables.length - 1} aria-label="Move down" onClick={() => set({ variables: moveItem(draft.variables, index, index + 1) })}>↓</Button>
                                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => set({ variables: draft.variables.filter((_, at) => at !== index), targetVariable: '', environmentVariable: '' })}><Trash2Icon /> Remove</Button>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {targetOptions.length ? <SelectField label="Target variable" value={draft.targetVariable} clearLabel="None" options={targetOptions} onChange={(value) => set({ targetVariable: value })} /> : null}
                        {environmentOptions.length ? <SelectField label="Environment variable" value={draft.environmentVariable} clearLabel="None" options={environmentOptions} onChange={(value) => set({ environmentVariable: value })} /> : null}
                    </div>
                    <SwitchField label="Enabled" hint="Disabled playbooks stay listed but cannot be run." checked={draft.enabled} onChange={(enabled) => set({ enabled })} />
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={Boolean(problemNow) || saving} title={problemNow ?? undefined} onClick={() => { if (problemNow) { setProblem(problemNow); return; } onSave(draft); }}>{saving ? 'Saving…' : draft.id ? 'Save' : 'Create'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function RunDialog({ playbook, onClose }: { playbook: PlaybookView; onClose: () => void }) {
    const navigate = useNavigate();
    const [values, setValues] = useState<Record<string, string>>(() => initialValues(playbook.variables));
    const [touched, setTouched] = useState(false);
    const errors = valueErrors(playbook.variables, values);
    const run = useMutation(orpc.playbooks.run.mutationOptions());
    const submit = async () => {
        setTouched(true);
        if (Object.keys(errors).length) return;
        try {
            const result = await run.mutateAsync({ id: playbook.id, variables: cleanValues(playbook.variables, values) });
            toast.success(result.created ? 'Playbook started' : 'A matching job is already running');
            onClose();
            void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not run the playbook');
        }
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Run {playbook.name}</DialogTitle>
                    <DialogDescription>{playbook.description || 'Fill in the variables this playbook asks for.'}</DialogDescription>
                </DialogHeader>
                <div className="grid gap-3">
                    {!playbook.variables.length ? <p className="text-sm text-muted-foreground">This playbook needs no values.</p> : null}
                    {playbook.variables.map((variable) => (
                        <TextField
                            key={variable.key}
                            label={`${variable.label}${variable.required ? ' *' : ''}`}
                            hint={variable.help || undefined}
                            value={values[variable.key] ?? ''}
                            onChange={(value) => setValues((current) => ({ ...current, [variable.key]: value }))}
                        />
                    ))}
                    {touched && Object.keys(errors).length ? <Notice tone="err" title="Check the values">{Object.entries(errors).map(([key, message]) => <span key={key} className="block">{key}: {message}</span>)}</Notice> : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={run.isPending} onClick={() => void submit()}><PlayIcon /> {run.isPending ? 'Starting…' : 'Run'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function PlaybooksTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const list = useQuery(orpc.playbooks.list.queryOptions({ input: {} }));
    const [editing, setEditing] = useState<PlaybookDraft | null>(null);
    const [running, setRunning] = useState<PlaybookView | null>(null);
    const refresh = () => void invalidateRouters(queryClient, 'playbooks');
    const create = useMutation(orpc.playbooks.create.mutationOptions({ onSuccess: refresh }));
    const update = useMutation(orpc.playbooks.update.mutationOptions({ onSuccess: refresh }));
    const remove = useMutation(orpc.playbooks.remove.mutationOptions({ onSuccess: refresh }));
    const duplicate = useMutation(orpc.playbooks.duplicate.mutationOptions({ onSuccess: refresh }));
    const playbooks = (list.data?.playbooks ?? []).filter((playbook) => scope === 'global' || playbook.scope === scope);
    const saving = create.isPending || update.isPending;

    const save = async (draft: PlaybookDraft) => {
        try {
            const input = draftToInput(draft);
            if (draft.id) await update.mutateAsync({ id: draft.id, patch: input });
            else await create.mutateAsync(input);
            toast.success(draft.id ? 'Playbook saved' : 'Playbook created');
            setEditing(null);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the playbook');
        }
    };

    return (
        <div className="grid gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">Reusable task templates. Running one starts an ordinary job.</p>
                <Button size="sm" disabled={!canWrite} title={canWrite ? undefined : 'Read-only access'} onClick={() => setEditing(newDraft())}><PlusIcon /> New playbook</Button>
            </div>
            {list.isLoading ? <ListSkeleton rows={3} /> : list.isError ? (
                <Notice tone="err" title="Could not load the playbooks">{list.error.message}</Notice>
            ) : !playbooks.length ? (
                <EmptyState icon={<BookOpenIcon />} title="No playbooks in this scope" action={canWrite ? <Button variant="outline" onClick={() => setEditing(newDraft())}><PlusIcon /> New playbook</Button> : undefined}>
                    Write one instruction once, declare the values it needs, then run it whenever the same work comes up again.
                </EmptyState>
            ) : (
                <div className="grid gap-3 md:grid-cols-2">
                    {playbooks.map((playbook) => (
                        <div key={playbook.id} className="grid gap-3 rounded-lg border p-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <p className="font-medium break-words">{playbook.name}</p>
                                    <p className="line-clamp-2 text-sm text-muted-foreground">{playbook.description || 'No description.'}</p>
                                </div>
                                <div className="flex flex-wrap gap-1">
                                    <Badge variant="secondary">{MODE_LABEL[playbook.mode]}</Badge>
                                    <Badge variant="outline">{playbook.category}</Badge>
                                    {playbook.builtin ? <Badge variant="outline">Built-in</Badge> : null}
                                    {!playbook.enabled ? <Badge variant="secondary">Disabled</Badge> : null}
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-1">
                                <Button size="sm" disabled={!playbook.enabled} onClick={() => setRunning(playbook)}><PlayIcon /> Run</Button>
                                <Button size="sm" variant="outline" disabled={!canWrite} onClick={() => setEditing(draftOf(playbook))}><PencilIcon /> Edit</Button>
                                <Button size="sm" variant="ghost" disabled={!canWrite || duplicate.isPending} onClick={() => void duplicate.mutateAsync({ id: playbook.id }).then(() => toast.success('Playbook copied')).catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'Could not copy it'))}><CopyIcon /> Duplicate</Button>
                                {!playbook.builtin && canWrite ? (
                                    <ConfirmDialog title={`Delete ${playbook.name}?`} description="Schedules that point at this playbook will have nothing to run." confirmLabel="Delete" destructive onConfirm={() => void remove.mutateAsync({ id: playbook.id }).then(() => toast.success('Playbook deleted')).catch((error: unknown) => toast.error(error instanceof Error ? error.message : 'Could not delete it'))}>
                                        <Button size="sm" variant="ghost" className="text-destructive"><Trash2Icon /> Delete</Button>
                                    </ConfirmDialog>
                                ) : null}
                            </div>
                        </div>
                    ))}
                </div>
            )}
            {editing ? <PlaybookEditor key={editing.id ?? 'new'} draft={editing} scope={scope} saving={saving} onClose={() => setEditing(null)} onSave={(draft) => void save(draft)} /> : null}
            {running ? <RunDialog playbook={running} onClose={() => setRunning(null)} /> : null}
        </div>
    );
}
