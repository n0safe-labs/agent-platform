import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { BoxesIcon, CalendarClockIcon, GitBranchIcon, HistoryIcon, PlayIcon, SaveIcon, ShieldCheckIcon, WorkflowIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, Stat, SwitchField, TextField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { keyFromName, linesOf, names, num, parseJsonObject, prettyJson, str } from '@/lib/studio';
import type { DocumentView } from './documents';
import { useDocumentActions, useDocuments } from './documents';
import { DocumentGrid, EditorDialog, IssueList, JsonField, ResultBlock, VersionHistoryDialog } from './panels';
import { batchesWf, cronFromTrigger, levelsWf, parseWorkflow, planWf, simulateWf, validateWf, workflowTemplates } from './specs';

const TRIGGER_KINDS = ['manual', 'issue', 'pr', 'schedule', 'webhook', 'chat', 'failure'] as const;
const STEP_KINDS = ['agent', 'check', 'approval', 'join', 'compensation'] as const;

interface StepLine {
    id: string;
    dependsOn: string;
    kind: string;
    prompt: string;
}

function stepText(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const step = entry as Record<string, unknown>;
            const id = str(step.id);
            if (!id) return [];
            return [`${id} | ${names(step.dependsOn).join(', ')} | ${str(step.kind, 'agent')} | ${str(step.prompt)}`];
        })
        .join('\n');
}

function parseSteps(text: string, extras: ReadonlyMap<string, Record<string, unknown>>): Array<Record<string, unknown>> {
    return linesOf(text).map((line) => {
        const [id = '', depends = '', kind = 'agent', ...prompt] = line.split('|').map((part) => part.trim());
        return {
            ...(extras.get(id) ?? {}),
            id,
            dependsOn: depends.split(',').map((dependency) => dependency.trim()).filter(Boolean),
            kind: (STEP_KINDS as readonly string[]).includes(kind) ? kind : 'agent',
            prompt: prompt.join(' | ') || null,
        };
    });
}

function extrasBy(value: unknown, key: string, omit: readonly string[]): Map<string, Record<string, unknown>> {
    const map = new Map<string, Record<string, unknown>>();
    if (!Array.isArray(value)) return map;
    for (const entry of value) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        const id = str(record[key]);
        if (id) map.set(id, Object.fromEntries(Object.entries(record).filter(([field]) => !omit.includes(field))));
    }
    return map;
}

function inputText(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const input = entry as Record<string, unknown>;
            const key = str(input.key ?? input.name);
            return key ? [`${key} = ${str(input.default)}`] : [];
        })
        .join('\n');
}

function parseInputs(text: string, extras: ReadonlyMap<string, Record<string, unknown>>): Array<Record<string, unknown>> {
    return linesOf(text).flatMap((line) => {
        const cut = line.search(/[=:]/);
        const key = (cut < 0 ? line : line.slice(0, cut)).trim();
        if (!key) return [];
        const fallback = cut < 0 ? null : line.slice(cut + 1).trim() || null;
        return [{ type: 'string', label: '', required: false, options: [], description: '', ...(extras.get(key) ?? {}), key, default: fallback }];
    });
}

function WorkflowSummary({ data, documentKey }: { data: Record<string, unknown>; documentKey: string }) {
    const steps = Array.isArray(data.steps) ? data.steps.length : 0;
    const sla = data.sla && typeof data.sla === 'object' ? (data.sla as Record<string, unknown>) : null;
    return (
        <div className="grid gap-2">
            <p className="line-clamp-2">{str(data.description) || `Workflow ${documentKey}`}</p>
            <div className="flex flex-wrap gap-1">
                <Badge variant="secondary">v{num(data.version, 1)}</Badge>
                <Badge variant="secondary">{steps} step{steps === 1 ? '' : 's'}</Badge>
                <Badge variant="outline">{str((data.trigger as Record<string, unknown> | undefined)?.kind, 'manual')}</Badge>
                {sla ? <Badge variant="secondary">SLA {Math.round(num(sla.durationSeconds) / 60)}m</Badge> : null}
            </div>
        </div>
    );
}

function TemplateGallery({ scope, canWrite, onCreated }: { scope: string; canWrite: boolean; onCreated: (document: DocumentView) => void }) {
    const templates = workflowTemplates();
    const actions = useDocumentActions();
    const documents = useDocuments('workflow', scope);
    const [busy, setBusy] = useState('');
    const taken = (documents.data?.documents ?? []).map((document) => document.key);
    return (
        <section className="grid gap-2">
            <h3 className="text-sm font-medium">Start from a template</h3>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {templates.map((template) => (
                    <Card key={template.id}>
                        <CardHeader>
                            <CardTitle className="text-base">{template.name}</CardTitle>
                            <CardDescription>{template.description || `Workflow template ${template.id}`}</CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary">{template.spec.steps.length} steps</Badge>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={!canWrite || busy === template.id}
                                onClick={async () => {
                                    setBusy(template.id);
                                    try {
                                        const key = keyFromName(template.name || template.id, taken);
                                        const result = await actions.put.mutateAsync({ kind: 'workflow', scope, key, data: template.spec });
                                        toast.success(`Created ${key} from ${template.name}`);
                                        onCreated(result.document);
                                    } catch (error) {
                                        toast.error(error instanceof Error ? error.message : 'Could not use the template');
                                    } finally {
                                        setBusy('');
                                    }
                                }}
                            >
                                <BoxesIcon /> Use template
                            </Button>
                        </CardContent>
                    </Card>
                ))}
            </div>
        </section>
    );
}

function WorkflowEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const stepExtras = extrasBy(data.steps, 'id', ['id', 'dependsOn', 'kind', 'prompt']);
    const inputExtras = extrasBy(data.inputs, 'key', ['key', 'default']);
    const trigger = data.trigger && typeof data.trigger === 'object' ? (data.trigger as Record<string, unknown>) : {};
    const sla = data.sla && typeof data.sla === 'object' ? (data.sla as Record<string, unknown>) : null;
    const gate = data.publishGate && typeof data.publishGate === 'object' ? (data.publishGate as Record<string, unknown>) : {};
    const [id, setId] = useState(() => str(data.id, keyFromName(document.key)));
    const [name, setName] = useState(() => str(data.name, document.key));
    const [version, setVersion] = useState(() => num(data.version, 1));
    const [description, setDescription] = useState(() => str(data.description));
    const [triggerKind, setTriggerKind] = useState(() => str(trigger.kind, 'manual'));
    const [triggerDetail, setTriggerDetail] = useState(() => str(trigger.detail));
    const [steps, setSteps] = useState(() => stepText(data.steps));
    const [inputs, setInputs] = useState(() => inputText(data.inputs));
    const [slaMinutes, setSlaMinutes] = useState(() => (sla ? Math.max(1, Math.round(num(sla.durationSeconds) / 60)) : 60));
    const [warnAtPercent, setWarnAtPercent] = useState(() => num(sla?.warnAtPercent, 80));
    const [gateChecks, setGateChecks] = useState(() => names(gate.checks).join('\n'));
    const [requiresApproval, setRequiresApproval] = useState(() => gate.requiresApproval === true);
    const [rest, setRest] = useState(() => ({
        artifacts: Array.isArray(data.artifacts) ? data.artifacts : [],
        onFailure: data.onFailure && typeof data.onFailure === 'object' ? data.onFailure : { compensations: [], continueOnFailure: false },
        metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
    }));
    const [raw, setRaw] = useState(() => prettyJson(data));
    const [rawMode, setRawMode] = useState(false);
    const [problem, setProblem] = useState('');
    const [validation, setValidation] = useState<unknown>(undefined);
    const [savedValidation, setSavedValidation] = useState<unknown>(undefined);
    const [plan, setPlan] = useState<unknown>(undefined);
    const [simulation, setSimulation] = useState<unknown>(undefined);
    const [simInputs, setSimInputs] = useState('{\n  \n}');
    const [simProblem, setSimProblem] = useState('');
    const [scheduleOpen, setScheduleOpen] = useState(false);
    const [scheduleName, setScheduleName] = useState(() => `${str(data.name, document.key)} schedule`);
    const [scheduleCron, setScheduleCron] = useState(() => cronFromTrigger(str(trigger.detail)));
    const [scheduleScope, setScheduleScope] = useState(document.scope);
    const [scheduleEnabled, setScheduleEnabled] = useState(false);

    const validateDocument = useMutation(
        orpc.workflows.validate.mutationOptions({
            onSuccess: (result) => {
                setSavedValidation(result);
                if (result.valid) toast.success(`Saved version v${result.document.version} is valid`);
                else toast.error(`${result.errors.length} problem${result.errors.length === 1 ? '' : 's'} in saved version v${result.document.version}`);
            },
            onError: (failure) => toast.error(failure.message),
        }),
    );
    const createSchedule = useMutation(
        orpc.schedules.create.mutationOptions({
            onSuccess: (result) => {
                toast.success(`Schedule “${result.schedule.name}” created ${result.schedule.enabled ? 'active' : 'paused'}`);
                setScheduleOpen(false);
            },
            onError: (failure) => toast.error(failure.message),
        }),
    );

    const build = (): Record<string, unknown> => ({
        id: id.trim(),
        name: name.trim(),
        version,
        description: description.trim(),
        trigger: { kind: triggerKind, detail: triggerDetail.trim() || null },
        inputs: parseInputs(inputs, inputExtras),
        steps: parseSteps(steps, stepExtras),
        artifacts: rest.artifacts,
        sla: { durationSeconds: Math.max(1, Math.round(slaMinutes * 60)), warnAtPercent, escalateAfterSeconds: num(sla?.escalateAfterSeconds, 0) },
        onFailure: rest.onFailure,
        publishGate: { requiresApproval, checks: linesOf(gateChecks) },
        metadata: rest.metadata,
    });

    const spec = (): Record<string, unknown> => {
        if (!rawMode) return build();
        const parsed = parseJsonObject(raw);
        if (!parsed.ok) throw new Error(parsed.error);
        return parsed.value;
    };

    const parsedSpec = () => {
        try {
            return parseWorkflow(spec());
        } catch (error) {
            setProblem(error instanceof Error ? error.message : 'The spec could not be read');
            return null;
        }
    };

    const parsedOrProblems = () => {
        const parsed = parsedSpec();
        if (!parsed) return null;
        if (!parsed.ok) { setValidation(parsed.issues); setProblem('Fix the highlighted fields first.'); return null; }
        setProblem('');
        return parsed;
    };

    const switchMode = (toRaw: boolean) => {
        if (toRaw) setRaw(prettyJson(build()));
        else {
            const parsed = parseJsonObject(raw);
            if (!parsed.ok) { setProblem(parsed.error); return; }
            const value = parsed.value;
            const valueSla = value.sla && typeof value.sla === 'object' ? (value.sla as Record<string, unknown>) : null;
            const valueGate = value.publishGate && typeof value.publishGate === 'object' ? (value.publishGate as Record<string, unknown>) : {};
            const valueTrigger = value.trigger && typeof value.trigger === 'object' ? (value.trigger as Record<string, unknown>) : {};
            setId(str(value.id, id));
            setName(str(value.name, name));
            setVersion(num(value.version, version));
            setDescription(str(value.description));
            setTriggerKind(str(valueTrigger.kind, triggerKind));
            setTriggerDetail(str(valueTrigger.detail));
            setSteps(stepText(value.steps));
            setInputs(inputText(value.inputs));
            setSlaMinutes(valueSla ? Math.max(1, Math.round(num(valueSla.durationSeconds) / 60)) : slaMinutes);
            setWarnAtPercent(num(valueSla?.warnAtPercent, warnAtPercent));
            setGateChecks(names(valueGate.checks).join('\n'));
            setRequiresApproval(valueGate.requiresApproval === true);
            setRest({
                artifacts: Array.isArray(value.artifacts) ? value.artifacts : [],
                onFailure: value.onFailure && typeof value.onFailure === 'object' ? value.onFailure : { compensations: [], continueOnFailure: false },
                metadata: value.metadata && typeof value.metadata === 'object' ? value.metadata : {},
            });
        }
        setProblem('');
        setRawMode(toRaw);
    };

    const save = async () => {
        const parsed = parsedSpec();
        if (!parsed) return;
        if (!parsed.ok) { setValidation(parsed.issues); setProblem('Fix the highlighted fields before saving.'); return; }
        try {
            await actions.put.mutateAsync({ kind: 'workflow', scope: document.scope, key: document.key, data: parsed.value });
            toast.success('Workflow saved as a new version');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the workflow');
        }
    };

    const scheduleWorkflow = () => {
        const workflowScope = scheduleScope.trim() || document.scope;
        createSchedule.mutate({
            name: scheduleName.trim() || `${str(data.name, document.key)} schedule`,
            scope: workflowScope,
            cron: scheduleCron.trim(),
            mode: 'investigate',
            target: { type: 'task' },
            instruction: [
                `Recurring reminder for workflow document ${workflowScope}/${document.key} (saved v${document.version}, spec ${id.trim()} v${version}).`,
                'Schedules cannot start workflow runs yet: open Workflow runs and start this document with its inputs.',
            ].join('\n'),
            variables: { workflowScope, workflowKey: document.key, workflowSpec: `${id.trim()}@${version}` },
            enabled: scheduleEnabled,
        });
    };

    // Read-only preview: never sets state during render.
    let preview: ReturnType<typeof parseWorkflow> | null = null;
    try { preview = parseWorkflow(spec()); } catch { preview = null; }
    const levels = preview?.ok ? levelsWf(preview.value) : null;
    const liveBatches = preview?.ok ? batchesWf(preview.value) : [];
    const liveEstimate = preview?.ok ? planWf(preview.value) : null;
    const estimate = plan && typeof plan === 'object' ? (plan as Record<string, unknown>) : null;
    const approvalSteps = preview?.ok ? preview.value.steps.filter((step) => step.kind === 'approval').map((step) => step.id) : [];

    return (
        <EditorDialog
            title={`Workflow · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. Saving always writes a new version.`}
            onSave={() => void save()}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <Button type="button" variant="outline" onClick={() => switchMode(!rawMode)}>{rawMode ? 'Back to fields' : 'Raw JSON'}</Button>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void save()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : 'Save new version'}</Button>
                </>
            }
        >
            <div className="grid gap-4">
                {problem ? <Notice tone="err" title="The spec is not ready">{problem}</Notice> : null}
                {!canWrite ? <Notice tone="warn" title="Read-only">You can validate and simulate this workflow; saving needs an administrator.</Notice> : null}
                {rawMode ? (
                    <JsonField label="Workflow spec" value={raw} onChange={setRaw} rows={18} />
                ) : (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <TextField label="Id" value={id} onChange={setId} hint="Lower-case letters, digits and dashes; the workflow's own id." />
                            <TextField label="Version" type="number" value={String(version)} onChange={(value) => setVersion(Math.max(1, Math.round(num(value, 1))))} />
                        </div>
                        <TextField label="Name" value={name} onChange={setName} />
                        <TextField label="Description" value={description} onChange={setDescription} />
                        <div className="grid gap-3 sm:grid-cols-2">
                            <SelectField label="Trigger" value={triggerKind} options={TRIGGER_KINDS.map((kind) => ({ value: kind, label: kind }))} onChange={(value) => { if (value) setTriggerKind(value); }} />
                            <TextField label="Trigger detail" value={triggerDetail} onChange={setTriggerDetail} placeholder="cron expression, webhook path…" />
                        </div>
                        <Field label="Steps" hint="One per line: step-id | dependencies (comma-separated) | kind | prompt.">
                            <Textarea value={steps} rows={6} className="font-mono text-xs" spellCheck={false} onChange={(event) => setSteps(event.target.value)} />
                        </Field>
                        <Field label="Inputs" hint="One per line: key = default. Existing types and descriptions are kept.">
                            <Textarea value={inputs} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setInputs(event.target.value)} />
                        </Field>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <TextField label="SLA (minutes)" type="number" value={String(slaMinutes)} onChange={(value) => setSlaMinutes(Math.max(1, num(value, 60)))} />
                            <TextField label="Warn at (%)" type="number" value={String(warnAtPercent)} onChange={(value) => setWarnAtPercent(Math.min(100, Math.max(1, num(value, 80))))} />
                        </div>
                        <Field label="Publish gate" hint="Check names that must pass before publishing.">
                            <div className="grid gap-3">
                                <Textarea value={gateChecks} rows={2} className="font-mono text-xs" placeholder="tests, lint" onChange={(event) => setGateChecks(event.target.value)} />
                                <SwitchField label="Requires approval" checked={requiresApproval} onChange={setRequiresApproval} />
                            </div>
                        </Field>
                    </>
                )}

                <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" onClick={() => { const parsed = parsedOrProblems(); if (parsed?.ok) setValidation(validateWf(parsed.value)); }}><ShieldCheckIcon /> Validate DAG</Button>
                    <Button type="button" variant="outline" disabled={validateDocument.isPending} onClick={() => validateDocument.mutate({ scope: document.scope, key: document.key })}><ShieldCheckIcon /> Validate saved version</Button>
                    <Button type="button" variant="outline" onClick={() => { const parsed = parsedOrProblems(); if (parsed?.ok) setPlan(planWf(parsed.value)); }}><WorkflowIcon /> Estimate</Button>
                    <Button type="button" variant="outline" disabled={!canWrite} title={canWrite ? undefined : 'Creating a schedule needs an administrator'} onClick={() => setScheduleOpen(true)}><CalendarClockIcon /> Schedule…</Button>
                </div>
                {validation !== undefined ? <IssueList result={validation} /> : null}
                {savedValidation ? (
                    <section className="grid gap-2">
                        <p className="text-xs text-muted-foreground">Saved document, as the runner would load it — unsaved edits are not included.</p>
                        <IssueList result={savedValidation} empty="The saved version passes every check." />
                    </section>
                ) : null}
                <section className="grid gap-2">
                    <p className="text-sm font-medium">Topological levels</p>
                    {levels === null ? <Notice tone="err" title="The graph has a cycle">Remove the dependency that points back and it becomes a DAG again.</Notice> : !levels.length ? <p className="text-sm text-muted-foreground">Add steps to see the order.</p> : (
                        <ol className="grid gap-2">
                            {levels.map((level, index) => (
                                <li key={index} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                                    <span className="text-xs font-medium text-muted-foreground">Level {index + 1}</span>
                                    {level.map((step) => <Badge key={step} variant="secondary">{step}</Badge>)}
                                </li>
                            ))}
                        </ol>
                    )}
                </section>
                {liveEstimate ? (
                    <div className="grid gap-2 sm:grid-cols-3">
                        <Stat label="SLA" value={`${Math.round(liveEstimate.durationSeconds / 60)}m`} />
                        <Stat label="Estimated cost" value={`$${liveEstimate.costUsd.toFixed(2)}`} />
                        <Stat label="Parallel batches" value={String(liveBatches.length)} />
                    </div>
                ) : null}
                {liveBatches.length ? (
                    <div className="grid gap-1">
                        {liveBatches.map((batch) => <p key={batch.level} className="rounded-md border px-3 py-2 text-sm">Batch {batch.level}: {batch.steps.join(' · ')}</p>)}
                    </div>
                ) : null}
                {estimate ? (
                    <section className="grid gap-3">
                        <p className="text-sm font-medium">Estimate</p>
                        <div className="grid gap-2 sm:grid-cols-4">
                            <Stat label="Duration" value={`${Math.round(num(estimate.durationSeconds) / 60)}m`} />
                            <Stat label="Cost" value={`$${num(estimate.costUsd).toFixed(2)}`} />
                            <Stat label="Tokens" value={num(estimate.tokens).toLocaleString()} />
                            <Stat label="Parallel width" value={String(num(estimate.parallelWidth))} />
                        </div>
                        {Array.isArray(estimate.batches) ? (
                            <div className="grid gap-1">
                                {estimate.batches.map((batch, index) => {
                                    const record = batch && typeof batch === 'object' ? (batch as Record<string, unknown>) : {};
                                    return <p key={index} className="rounded-md border px-3 py-2 text-sm">Batch {num(record.level, index + 1)}: {names(record.steps).join(' · ') || '—'}</p>;
                                })}
                            </div>
                        ) : null}
                        {Array.isArray(estimate.criticalPath) ? <p className="text-sm">Critical path: <span className="font-mono">{names(estimate.criticalPath).join(' → ')}</span></p> : null}
                        <ResultBlock label="Full estimate" value={plan} />
                    </section>
                ) : null}
                {preview?.ok ? (
                    <section className="grid gap-2 rounded-md border p-3">
                        <p className="text-sm font-medium">Gates</p>
                        <p className="text-sm text-muted-foreground">
                            Publish gate: {preview.value.publishGate.requiresApproval ? 'approval required' : 'no approval'} · {preview.value.publishGate.checks.length} checks
                        </p>
                        <p className="text-sm text-muted-foreground">
                            SLA: {preview.value.sla ? `${Math.round(preview.value.sla.durationSeconds / 60)}m (warn at ${preview.value.sla.warnAtPercent}%)` : 'none declared'}
                        </p>
                        <p className="text-sm text-muted-foreground">Approval steps: {approvalSteps.length ? approvalSteps.join(', ') : 'none'}</p>
                    </section>
                ) : null}

                <section className="grid gap-2 rounded-md border p-3">
                    <p className="flex items-center gap-1.5 text-sm font-medium"><PlayIcon className="size-4" /> Simulate with inputs</p>
                    <JsonField label="Inputs (JSON object)" value={simInputs} onChange={setSimInputs} rows={5} error={simProblem} />
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-fit"
                        onClick={() => {
                            const parsed = parsedOrProblems();
                            if (!parsed?.ok) return;
                            const values = parseJsonObject(simInputs);
                            if (!values.ok) { setSimProblem(values.error); return; }
                            setSimProblem('');
                            setSimulation(simulateWf(parsed.value, values.value));
                        }}
                    >
                        Run simulation
                    </Button>
                    <ResultBlock label="Simulation" value={simulation} />
                </section>

                <p className="text-xs text-muted-foreground">Tip: Ctrl/Cmd+S saves a new version.</p>

                <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
                    <DialogContent className="sm:max-w-lg">
                        <DialogHeader>
                            <DialogTitle>Schedule “{str(data.name, document.key)}”</DialogTitle>
                            <DialogDescription>A recurring investigation that points at this workflow document.</DialogDescription>
                        </DialogHeader>
                        <Notice tone="warn" title="Schedules do not start workflow runs">
                            The schedule runner only starts reviews, tests and investigations. This files a recurring investigation that names
                            the workflow so someone can start the run from Workflow runs; it never advances a workflow itself.
                        </Notice>
                        <div className="grid gap-3">
                            <TextField label="Name" value={scheduleName} onChange={setScheduleName} />
                            <div className="grid gap-3 sm:grid-cols-2">
                                <TextField label="Cron" value={scheduleCron} onChange={setScheduleCron} hint="Five fields, in the schedule's timezone." />
                                <TextField label="Workflow scope" value={scheduleScope} onChange={setScheduleScope} hint="Recorded in the investigation, not a start address." />
                            </div>
                            <SwitchField label="Start enabled" hint="Off by default: review the schedule before it files investigation jobs." checked={scheduleEnabled} onChange={setScheduleEnabled} />
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setScheduleOpen(false)}>Cancel</Button>
                            <Button type="button" disabled={createSchedule.isPending || !scheduleCron.trim()} onClick={scheduleWorkflow}>
                                <CalendarClockIcon /> {createSchedule.isPending ? 'Creating…' : 'Create schedule'}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        </EditorDialog>
    );
}

export function WorkflowsTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const documents = useDocuments('workflow', scope);

    return (
        <div className="grid gap-6">
            <TemplateGallery scope={scope} canWrite={canWrite} onCreated={setEditing} />
            <DocumentGrid
                kind="workflow"
                scope={scope}
                canWrite={canWrite}
                icon={<GitBranchIcon />}
                emptyTitle="No workflows yet"
                emptyBody="A workflow is a DAG of steps with gates, an SLA and a cost estimate. Validate it to see the topological levels and the parallel batches."
                createLabel="New workflow"
                createData={{ version: 1, trigger: { kind: 'manual', detail: null }, steps: [{ id: 'work', kind: 'agent', prompt: 'Do the task.' }] }}
                summary={(document) => <WorkflowSummary data={document.data} documentKey={document.key} />}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            {editing ? <WorkflowEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {history ? (
                <VersionHistoryDialog
                    address={{ kind: 'workflow', scope: history.scope, key: history.key }}
                    current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data}
                    canWrite={canWrite}
                    onClose={() => setHistory(null)}
                />
            ) : null}
        </div>
    );
}
