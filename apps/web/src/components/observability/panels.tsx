import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, FlameIcon, FlaskConicalIcon, GaugeIcon, PlusIcon, RadarIcon, Trash2Icon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, ListSkeleton, Notice, SelectField, Stat, StatusBadge, toast, type Tone } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { TERMINAL_STATES, duration, eventKind, relativeTime } from '@/lib/format';
import { formatPercent, jobDurationMs, type ObservabilityJob } from '@/lib/observability';
import { buildSession, type JobEvent } from '@/lib/session';
import {
    compareVariantOutcomes,
    detectCostAnomalies,
    diffLines,
    evalCopyText,
    evaluateBudgets,
    previewAssignment,
    putLatencyBudget,
    readEvalCases,
    readExperiments,
    readLatencyBudgets,
    removeEvalCase,
    removeExperiment,
    removeLatencyBudget,
    stableVariantIndex,
    summarizeTools,
    traceSteps,
    upsertEvalCase,
    upsertExperiment,
    writeEvalCases,
    writeExperiments,
    writeLatencyBudgets,
    type BudgetScope,
    type DailySpend,
    type EvalCase,
    type Experiment,
    type LatencyBudget,
    type Variant,
} from './analytics';
import { Section } from './section';

const NO_EVENTS: JobEvent[] = [];
const toneOf = (tone: string): Tone => (tone === 'accent' ? 'info' : (tone as Tone));
const external = 'inline-flex items-center gap-1 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

async function copyText(value: string, label: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(value);
        toast.success(label);
    } catch {
        toast.error('Clipboard is blocked in this browser');
    }
}

/* ------------------------------------------------------------------ evaluation suites */

const EMPTY_CASE = { id: '', name: '', task: '', checks: '' };

export function EvaluationPanel() {
    const [cases, setCases] = useState<EvalCase[]>([]);
    const [draft, setDraft] = useState(EMPTY_CASE);

    useEffect(() => setCases(readEvalCases()), []);

    const save = () => {
        const next = upsertEvalCase(cases, { id: draft.id || undefined, name: draft.name, task: draft.task, checks: draft.checks.split('\n') });
        if (next === cases) {
            toast.error('A case needs a name and a task');
            return;
        }
        setCases(next);
        writeEvalCases(next);
        setDraft(EMPTY_CASE);
        toast.success(draft.id ? 'Case updated' : 'Case saved');
    };

    const remove = (id: string) => {
        const next = removeEvalCase(cases, id);
        setCases(next);
        writeEvalCases(next);
        if (draft.id === id) setDraft(EMPTY_CASE);
    };

    return (
        <Section
            id="obs-evals"
            title="Evaluation suites"
            description="Local cases: a task and the checks a person should judge. Definitions live in this browser; there is no backend runner."
            action={<Badge variant="outline">{cases.length} case{cases.length === 1 ? '' : 's'}</Badge>}
        >
            <Notice tone="info" title="Nothing runs here">
                Cases are stored definitions only. Copy one into <Link to="/chat" className={external}>Chat</Link> or use it to create a job, then judge the checks yourself. This dashboard does not claim a result it did not observe.
            </Notice>
            <Card>
                <CardHeader>
                    <CardTitle className="text-base">{draft.id ? 'Edit case' : 'New case'}</CardTitle>
                    <CardDescription>Name it, write the task, and put one expected check per line.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <Field label="Name"><Input value={draft.name} maxLength={80} placeholder="Retry loop survives one failure" onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></Field>
                    <Field label="Prompt / task"><Textarea value={draft.task} rows={4} maxLength={4000} placeholder="What the agent should do…" onChange={(event) => setDraft({ ...draft, task: event.target.value })} /></Field>
                    <Field label="Expected checks" hint="One per line, judged by a person after the run."><Textarea value={draft.checks} rows={3} placeholder={'Retries exactly once\nLogs the original failure'} onChange={(event) => setDraft({ ...draft, checks: event.target.value })} /></Field>
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={!draft.name.trim() || !draft.task.trim()} onClick={save}>{draft.id ? 'Save changes' : 'Save case'}</Button>
                        {draft.id ? <Button size="sm" variant="ghost" onClick={() => setDraft(EMPTY_CASE)}>Cancel</Button> : null}
                    </div>
                </CardContent>
            </Card>
            {!cases.length ? (
                <EmptyState icon={<FlaskConicalIcon />} title="No eval cases yet">Add a task and a few checks above. They stay in this browser until you delete them.</EmptyState>
            ) : (
                <div className="grid gap-2">
                    {cases.map((entry) => (
                        <div key={entry.id} className="rounded-md border p-3 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium break-words">{entry.name}</span>
                                <Badge variant="outline">Not executed</Badge>
                                {entry.checks.length ? <Badge variant="secondary">{entry.checks.length} check{entry.checks.length === 1 ? '' : 's'}</Badge> : null}
                                <span className="ml-auto flex flex-wrap gap-1">
                                    <Button size="sm" variant="outline" onClick={() => void copyText(evalCopyText(entry), 'Case copied')}><CopyIcon />Copy to chat/job</Button>
                                    <Button size="sm" variant="ghost" onClick={() => setDraft({ id: entry.id, name: entry.name, task: entry.task, checks: entry.checks.join('\n') })}>Edit</Button>
                                    <Button size="sm" variant="ghost" onClick={() => remove(entry.id)}><Trash2Icon />Delete</Button>
                                </span>
                            </div>
                            <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{entry.task}</p>
                            {entry.checks.length ? (
                                <ul className="mt-2 grid gap-1 text-xs text-muted-foreground">
                                    {entry.checks.map((check, index) => <li key={`${entry.id}-${index}`}>☐ {check}</li>)}
                                </ul>
                            ) : null}
                            <p className="mt-2 text-xs text-muted-foreground">Saved {relativeTime(entry.updatedAt)}. No result is recorded because no runner executed it.</p>
                        </div>
                    ))}
                </div>
            )}
        </Section>
    );
}

/* ------------------------------------------------------------------ A/B experiments */

const EMPTY_VARIANT = { label: '', model: '', harness: '', promptLabel: '', promptVersion: '1', prompt: '', toolPreset: '' };
const EMPTY_EXPERIMENT = { id: '', name: '', salt: '', a: EMPTY_VARIANT, b: EMPTY_VARIANT };

const asVariant = (key: 'A' | 'B', draft: typeof EMPTY_VARIANT): Variant => ({ key, ...draft });
const toDraft = (variant: Variant): typeof EMPTY_VARIANT => ({ label: variant.label, model: variant.model, harness: variant.harness, promptLabel: variant.promptLabel, promptVersion: variant.promptVersion, prompt: variant.prompt, toolPreset: variant.toolPreset });
const variantSummary = (variant: Variant): string => [variant.model || 'any model', variant.harness || 'default harness', variant.toolPreset || 'default tools'].join(' · ');

export function ExperimentPanel({ jobs }: { jobs: ObservabilityJob[] }) {
    const [experiments, setExperiments] = useState<Experiment[]>([]);
    const [draft, setDraft] = useState(EMPTY_EXPERIMENT);
    const [previewJobId, setPreviewJobId] = useState('');

    useEffect(() => setExperiments(readExperiments()), []);
    useEffect(() => {
        if (!previewJobId && jobs[0]) setPreviewJobId(jobs[0].id);
    }, [jobs, previewJobId]);

    const save = () => {
        const next = upsertExperiment(experiments, {
            id: draft.id || undefined,
            name: draft.name,
            salt: draft.salt || undefined,
            variants: [asVariant('A', draft.a), asVariant('B', draft.b)],
        });
        if (next === experiments) {
            toast.error('An experiment needs a name and a label on both variants');
            return;
        }
        setExperiments(next);
        writeExperiments(next);
        setDraft(EMPTY_EXPERIMENT);
        toast.success(draft.id ? 'Experiment updated' : 'Experiment saved');
    };

    const remove = (id: string) => {
        const next = removeExperiment(experiments, id);
        setExperiments(next);
        writeExperiments(next);
        if (draft.id === id) setDraft(EMPTY_EXPERIMENT);
    };

    const preview = jobs.map((job) => job.id);

    return (
        <Section
            id="obs-experiments"
            title="A/B experiments"
            description="Two local variants (model, harness, prompt label/version, tool preset), a deterministic job-id preview, and outcomes only for jobs that carry a label."
            action={<Badge variant="outline">{experiments.length} experiment{experiments.length === 1 ? '' : 's'}</Badge>}
        >
            <Card>
                <CardHeader>
                    <CardTitle className="text-base">{draft.id ? 'Edit experiment' : 'New experiment'}</CardTitle>
                    <CardDescription>Nothing is assigned or run by the platform. The preview shows which side a job id would land on.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Experiment name"><Input value={draft.name} maxLength={80} placeholder="Prompt v2 vs v1" onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></Field>
                        <Field label="Assignment salt" hint="Optional. Changing it reshuffles the preview, not past jobs."><Input value={draft.salt} maxLength={80} placeholder={draft.id || 'generated on save'} onChange={(event) => setDraft({ ...draft, salt: event.target.value })} /></Field>
                    </div>
                    <div className="grid gap-4 lg:grid-cols-2">
                        {(['a', 'b'] as const).map((side) => {
                            const value = draft[side];
                            const key = side === 'a' ? 'A' : 'B';
                            return (
                                <fieldset key={side} className="grid gap-2 rounded-md border p-3">
                                    <legend className="px-1 text-sm font-medium">Variant {key}</legend>
                                    <Field label="Label" hint="Jobs may carry it as [label] or label: in the title/ref."><Input value={value.label} maxLength={40} placeholder={key === 'A' ? 'prompt-v2' : 'prompt-v1'} onChange={(event) => setDraft({ ...draft, [side]: { ...value, label: event.target.value } })} /></Field>
                                    <Field label="Model"><Input value={value.model} maxLength={120} placeholder="claude-sonnet-4" onChange={(event) => setDraft({ ...draft, [side]: { ...value, model: event.target.value } })} /></Field>
                                    <Field label="Harness"><Input value={value.harness} maxLength={120} placeholder="default" onChange={(event) => setDraft({ ...draft, [side]: { ...value, harness: event.target.value } })} /></Field>
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        <Field label="Prompt label"><Input value={value.promptLabel} maxLength={80} placeholder="planner" onChange={(event) => setDraft({ ...draft, [side]: { ...value, promptLabel: event.target.value } })} /></Field>
                                        <Field label="Prompt version"><Input value={value.promptVersion} maxLength={40} placeholder="1" onChange={(event) => setDraft({ ...draft, [side]: { ...value, promptVersion: event.target.value } })} /></Field>
                                    </div>
                                    <Field label="Tool preset"><Input value={value.toolPreset} maxLength={120} placeholder="read-only" onChange={(event) => setDraft({ ...draft, [side]: { ...value, toolPreset: event.target.value } })} /></Field>
                                    <Field label="Prompt text" hint="Used by the diff view."><Textarea value={value.prompt} rows={3} maxLength={8000} onChange={(event) => setDraft({ ...draft, [side]: { ...value, prompt: event.target.value } })} /></Field>
                                </fieldset>
                            );
                        })}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={!draft.name.trim() || !draft.a.label.trim() || !draft.b.label.trim()} onClick={save}>{draft.id ? 'Save changes' : 'Save experiment'}</Button>
                        {draft.id ? <Button size="sm" variant="ghost" onClick={() => setDraft(EMPTY_EXPERIMENT)}>Cancel</Button> : null}
                    </div>
                </CardContent>
            </Card>

            {!experiments.length ? (
                <EmptyState icon={<FlaskConicalIcon />} title="No experiments yet">Define two variants above. Outcomes stay empty until recent jobs carry a label or a matching model.</EmptyState>
            ) : experiments.map((entry) => {
                const comparison = compareVariantOutcomes(jobs, entry);
                const diff = diffLines(entry.variants[0].prompt, entry.variants[1].prompt);
                const split = previewAssignment(preview, entry.salt);
                const previewIndex = previewJobId.trim() ? stableVariantIndex(previewJobId.trim(), entry.salt) : null;
                return (
                    <Card key={entry.id}>
                        <CardHeader>
                            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                {entry.name}
                                <Badge variant="outline">salt {entry.salt}</Badge>
                                <span className="ml-auto flex gap-1">
                                    <Button size="sm" variant="ghost" onClick={() => setDraft({ id: entry.id, name: entry.name, salt: entry.salt, a: toDraft(entry.variants[0]), b: toDraft(entry.variants[1]) })}>Edit</Button>
                                    <Button size="sm" variant="ghost" onClick={() => remove(entry.id)}><Trash2Icon />Delete</Button>
                                </span>
                            </CardTitle>
                            <CardDescription>{entry.variants.map((variant) => `Variant ${variant.key}: ${variantSummary(variant)}`).join('  ·  ')}</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-4">
                            <div className="overflow-x-auto rounded-md border">
                                <table className="w-full min-w-[40rem] text-sm">
                                    <caption className="sr-only">Experiment variants</caption>
                                    <thead>
                                        <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                            <th scope="col" className="px-3 py-2 font-medium">Variant</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Label</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Model / harness</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Prompt</th>
                                            <th scope="col" className="px-3 py-2 font-medium">Tool preset</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {entry.variants.map((variant) => (
                                            <tr key={variant.key} className="border-b last:border-0">
                                                <th scope="row" className="px-3 py-2 text-left font-medium">{variant.key}</th>
                                                <td className="px-3 py-2"><Badge variant="secondary">{variant.label}</Badge></td>
                                                <td className="px-3 py-2 break-words">{variant.model || '—'} · {variant.harness || 'default'}</td>
                                                <td className="px-3 py-2">{variant.promptLabel} <span className="text-muted-foreground">v{variant.promptVersion}</span></td>
                                                <td className="px-3 py-2 break-words">{variant.toolPreset || 'default'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                                <Field label="Assignment preview by job id" hint="Deterministic: the same id and salt always land on the same side.">
                                    <Input value={previewJobId} placeholder={jobs[0]?.id ?? 'job id'} onChange={(event) => setPreviewJobId(event.target.value)} />
                                </Field>
                                <div className="grid gap-1 text-sm">
                                    <span className="text-xs uppercase tracking-wide text-muted-foreground">Preview</span>
                                    {previewIndex === null ? <span className="text-muted-foreground">Enter a job id to preview.</span> : (
                                        <span>Variant <Badge variant="outline">{entry.variants[previewIndex].label}</Badge></span>
                                    )}
                                    <span className="text-xs text-muted-foreground">Newest {jobs.length} jobs split {split.a} / {split.b} under this experiment's salt. This is a preview, not recorded assignment.</span>
                                </div>
                            </div>

                            {comparison.labeled === 0 ? (
                                <Notice tone="info" title="No labeled jobs">
                                    None of the newest {jobs.length} jobs carries a variant label in its title/ref or matches a variant model, so no outcome comparison is shown. The preview above is assignment only.
                                </Notice>
                            ) : (
                                <div className="overflow-x-auto rounded-md border">
                                    <table className="w-full min-w-[40rem] text-sm">
                                        <caption className="sr-only">Recent job outcomes by variant</caption>
                                        <thead>
                                            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                                <th scope="col" className="px-3 py-2 font-medium">Outcome</th>
                                                <th scope="col" className="px-3 py-2 font-medium">A · {entry.variants[0].label}</th>
                                                <th scope="col" className="px-3 py-2 font-medium">B · {entry.variants[1].label}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {([
                                                ['Jobs', (index: number) => comparison.rows[index].total],
                                                ['Finished', (index: number) => comparison.rows[index].score.finished],
                                                ['Succeeded', (index: number) => comparison.rows[index].score.succeeded],
                                                ['Failed / timed out', (index: number) => comparison.rows[index].score.failed],
                                                ['Success rate', (index: number) => formatPercent(comparison.rows[index].score.successRate, 1)],
                                                ['Median duration', (index: number) => duration(comparison.rows[index].score.medianDurationMs)],
                                                ['Average duration', (index: number) => duration(comparison.rows[index].score.averageDurationMs)],
                                            ] as const).map(([label, value]) => (
                                                <tr key={label} className="border-b last:border-0">
                                                    <th scope="row" className="px-3 py-2 text-left font-medium text-muted-foreground">{label}</th>
                                                    <td className="px-3 py-2">{value(0)}</td>
                                                    <td className="px-3 py-2">{value(1)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            <p className="text-xs text-muted-foreground">{comparison.unlabeled} recent job{comparison.unlabeled === 1 ? '' : 's'} unlabeled. A job counts only when its title/ref contains <code>[label]</code> or <code>label:</code>, or its model equals the variant's.</p>

                            <div className="grid gap-2">
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <span className="font-medium">Prompt diff</span>
                                    <span className="text-xs text-muted-foreground">A: {entry.variants[0].promptLabel} v{entry.variants[0].promptVersion} → B: {entry.variants[1].promptLabel} v{entry.variants[1].promptVersion}</span>
                                </div>
                                {entry.variants[0].prompt || entry.variants[1].prompt ? (
                                    <div className="max-h-64 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs leading-5" aria-label="Prompt diff">
                                        {diff.map((line, index) => (
                                            <div key={`${entry.id}-${index}`} className={line.type === 'add' ? 'bg-success/10 text-success' : line.type === 'remove' ? 'bg-destructive/10 text-destructive' : 'text-muted-foreground'}>
                                                <span aria-hidden="true">{line.type === 'add' ? '+ ' : line.type === 'remove' ? '- ' : '  '}</span>
                                                {line.text || ' '}
                                            </div>
                                        ))}
                                    </div>
                                ) : <Notice tone="info" title="Both prompts are empty">Add prompt text to either variant to see a diff.</Notice>}
                                <span className="text-xs text-muted-foreground">Line diff over the first 200 lines of each prompt; it is a definition diff, not a diff of what a job actually received.</span>
                            </div>
                        </CardContent>
                    </Card>
                );
            })}
        </Section>
    );
}

/* ------------------------------------------------------------------ tools, budgets, replay */

export function ToolAndTracePanel({ enabled, jobs }: { enabled: boolean; jobs: ObservabilityJob[] }) {
    const [selectedJobId, setSelectedJobId] = useState('');
    const [budgets, setBudgets] = useState<LatencyBudget[]>([]);
    const [budgetDraft, setBudgetDraft] = useState({ scope: 'job' as BudgetScope, name: '', seconds: '' });
    const [step, setStep] = useState(0);

    const selectedJob = jobs.find((job) => job.id === selectedJobId) ?? jobs[0];
    const jobId = selectedJob?.id ?? '';
    const jobOptions = jobs.map((job) => ({ value: job.id, label: `${job.sourceRef || job.repositoryFullName} · ${job.issueTitle || job.state}` }));
    const eventsQuery = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: { jobId, limit: 500, tail: true } }), enabled: enabled && Boolean(jobId) });
    const events = eventsQuery.data?.events ?? NO_EVENTS;
    const live = selectedJob ? !TERMINAL_STATES.includes(selectedJob.state) : false;
    const session = useMemo(() => buildSession(events, live), [events, live]);
    const tools = useMemo(() => summarizeTools(session.items.flatMap((item) => (item.kind === 'tool' ? [item.tool] : []))), [session]);
    const trace = useMemo(() => traceSteps(events), [events]);

    useEffect(() => setBudgets(readLatencyBudgets()), []);
    useEffect(() => setStep(0), [jobId]);

    const current = trace[Math.min(step, Math.max(0, trace.length - 1))];
    const jobMs = selectedJob ? jobDurationMs(selectedJob) : null;
    const violations = evaluateBudgets(budgets, { jobDurationMs: jobMs, tools });
    const hasDurations = jobMs !== null || tools.some((tool) => tool.durations > 0);
    const calls = tools.reduce((sum, tool) => sum + tool.calls, 0);
    const errors = tools.reduce((sum, tool) => sum + tool.errors, 0);
    const maxAverage = Math.max(1, ...tools.map((tool) => tool.averageMs ?? 0));
    const heat = (average: number | null): string => {
        if (average === null) return '';
        const ratio = average / maxAverage;
        return ratio > 0.75 ? 'bg-destructive/15' : ratio > 0.4 ? 'bg-warning/10' : '';
    };

    const setBudget = (scope: BudgetScope) => setBudgetDraft({ ...budgetDraft, scope, name: scope === 'job' ? '' : budgetDraft.name });
    const addBudget = () => {
        const seconds = Number(budgetDraft.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) {
            toast.error('Enter a positive number of seconds');
            return;
        }
        const next = putLatencyBudget(budgets, { scope: budgetDraft.scope, name: budgetDraft.name, maxMs: seconds * 1000 });
        if (next === budgets) {
            toast.error(budgetDraft.scope === 'tool' ? 'A tool budget needs a tool name' : 'Could not save that budget');
            return;
        }
        setBudgets(next);
        writeLatencyBudgets(next);
        setBudgetDraft({ scope: budgetDraft.scope, name: '', seconds: '' });
        toast.success('Budget saved');
    };
    const dropBudget = (id: string) => {
        const next = removeLatencyBudget(budgets, id);
        setBudgets(next);
        writeLatencyBudgets(next);
    };

    return (
        <>
            <Section
                id="obs-tools"
                title="Tool heatmap and latency budgets"
                description="Counts, errors and durations folded from the selected job's events, plus local thresholds. Nothing is aggregated across jobs."
                action={<Badge variant="outline">{tools.length} tool{tools.length === 1 ? '' : 's'} · {calls} call{calls === 1 ? '' : 's'}</Badge>}
            >
                <div className="grid gap-3 sm:grid-cols-2">
                    <SelectField label="Job for tool analytics and replay" value={jobId} options={jobOptions} onChange={(value) => setSelectedJobId(value)} placeholder="No recent jobs" />
                    <div className="grid gap-1 text-xs text-muted-foreground">
                        <span>Events are read from the existing job-events query (newest 500).</span>
                        <span>Tool errors include denials; durations only for calls whose host reported an end.</span>
                    </div>
                </div>

                {!enabled ? <Notice tone="info" title="Not loaded">Sign in as a member to load job events.</Notice> : !selectedJob ? (
                    <EmptyState icon={<WrenchIcon />} title="No recent jobs">Once a job exists, its tool calls and event trace appear here.</EmptyState>
                ) : eventsQuery.isLoading ? <ListSkeleton rows={3} /> : eventsQuery.isError ? (
                    <Notice tone="err" title="Could not load job events">{eventsQuery.error.message}</Notice>
                ) : !events.length ? (
                    <Notice tone="info" title="No events for this job">Tool counts, errors, durations and replay are unavailable. Nothing is inferred from other jobs.</Notice>
                ) : !tools.length ? (
                    <Notice tone="info" title="No tool events">This job has events but recorded no tool calls, so the heatmap is unavailable. The replay below still works.</Notice>
                ) : (
                    <div className="grid gap-2">
                        <div className="grid gap-3 sm:grid-cols-3">
                            <Stat label="Tool calls" value={calls} />
                            <Stat label="Tool errors" value={errors} tone={errors ? 'err' : 'ok'} />
                            <Stat label="Tools used" value={tools.length} />
                        </div>
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full min-w-[40rem] text-sm">
                                <caption className="sr-only">Tool counts, errors and durations for the selected job</caption>
                                <thead>
                                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                        <th scope="col" className="px-3 py-2 font-medium">Tool</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Calls</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Errors</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Average</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Max</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Timed calls</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {tools.map((tool) => (
                                        <tr key={tool.name} className={`border-b last:border-0 ${heat(tool.averageMs)}`}>
                                            <th scope="row" className="px-3 py-2 text-left font-medium break-all">{tool.name}</th>
                                            <td className="px-3 py-2 tabular-nums">{tool.calls}</td>
                                            <td className={`px-3 py-2 tabular-nums ${tool.errors ? 'font-medium text-destructive' : ''}`}>{tool.errors}</td>
                                            <td className="px-3 py-2 tabular-nums">{duration(tool.averageMs)}</td>
                                            <td className="px-3 py-2 tabular-nums">{duration(tool.maxMs)}</td>
                                            <td className="px-3 py-2 tabular-nums">{tool.durations} / {tool.calls}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-xs text-muted-foreground">Shading follows average duration relative to the slowest tool in this job. Calls without a reported end have no duration.</p>
                    </div>
                )}

                <div className="grid gap-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <GaugeIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                        <h3 className="text-sm font-medium">Latency budgets</h3>
                        <Badge variant="outline">local</Badge>
                        <span className="text-xs text-muted-foreground">Job-total and per-tool average thresholds, stored in this browser. The API reports no per-phase durations, so phase budgets are not offered.</span>
                    </div>
                    <div className="grid items-end gap-2 sm:grid-cols-[10rem_1fr_8rem_auto]">
                        <SelectField<BudgetScope> label="Scope" value={budgetDraft.scope} options={[{ value: 'job', label: 'Job total' }, { value: 'tool', label: 'Tool average' }]} onChange={(value) => value && setBudget(value)} />
                        <Field label="Tool name" hint={budgetDraft.scope === 'job' ? 'Not used for the job total.' : 'Must match the tool name above.'}><Input value={budgetDraft.name} disabled={budgetDraft.scope === 'job'} maxLength={80} placeholder="read_file" onChange={(event) => setBudgetDraft({ ...budgetDraft, name: event.target.value })} /></Field>
                        <Field label="Max seconds"><Input type="number" min={0} step="0.1" value={budgetDraft.seconds} placeholder="30" onChange={(event) => setBudgetDraft({ ...budgetDraft, seconds: event.target.value })} /></Field>
                        <Button size="sm" disabled={budgetDraft.scope === 'tool' && !budgetDraft.name.trim()} onClick={addBudget}><PlusIcon />Add</Button>
                    </div>
                    {budgets.length ? (
                        <ul className="grid gap-1 text-sm">
                            {budgets.map((budget) => (
                                <li key={budget.id} className="flex flex-wrap items-center gap-2 rounded border px-2 py-1">
                                    <Badge variant="secondary">{budget.scope === 'job' ? 'job total' : budget.name}</Badge>
                                    <span>≤ {duration(budget.maxMs)}</span>
                                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => dropBudget(budget.id)} aria-label={`Delete ${budget.scope === 'job' ? 'job' : budget.name} budget`}><Trash2Icon /></Button>
                                </li>
                            ))}
                        </ul>
                    ) : <p className="text-xs text-muted-foreground">No thresholds yet. Add one above to flag overruns from available durations.</p>}
                    {!budgets.length ? null : !hasDurations ? (
                        <Notice tone="info" title="No durations available">This job reports no total or tool durations, so no threshold can be compared. A missing duration is not a pass.</Notice>
                    ) : violations.length ? (
                        <ul className="grid gap-1" aria-label="Budget violations">
                            {violations.map((violation) => (
                                <li key={violation.budget.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                                    <StatusBadge tone="err">Over budget</StatusBadge>
                                    <span className="font-medium break-all">{violation.budget.scope === 'job' ? 'Job total' : violation.budget.name}</span>
                                    <span className="text-muted-foreground">{duration(violation.actualMs)} vs ≤ {duration(violation.budget.maxMs)} · {violation.sample}</span>
                                    <Badge variant="destructive" className="ml-auto">+{duration(violation.overMs)}</Badge>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <Notice tone="ok" title="Within budget">Every threshold with a comparable duration is respected for the selected job.</Notice>
                    )}
                </div>
            </Section>

            <Section
                id="obs-replay"
                title="Trace replay"
                description="Step through the selected job's stored events. Read-only: it does not re-run the job."
                action={<Badge variant="outline">{trace.length ? `${Math.min(step + 1, trace.length)} / ${trace.length}` : 'no steps'}</Badge>}
            >
                {!enabled || !selectedJob || eventsQuery.isLoading ? <ListSkeleton rows={2} /> : eventsQuery.isError ? (
                    <Notice tone="err" title="Could not load events">{eventsQuery.error.message}</Notice>
                ) : !current ? (
                    <EmptyState icon={<RadarIcon />} title="No events to replay">This job has no stored events.</EmptyState>
                ) : (
                    <div className="grid gap-3 rounded-md border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="outline" disabled={step <= 0} onClick={() => setStep(Math.max(0, step - 1))} aria-label="Previous step"><ChevronLeftIcon />Prev</Button>
                            <Button size="sm" variant="outline" disabled={step >= trace.length - 1} onClick={() => setStep(Math.min(trace.length - 1, step + 1))} aria-label="Next step">Next<ChevronRightIcon /></Button>
                            <Badge variant="outline">seq {current.seq}</Badge>
                            <StatusBadge tone={toneOf(eventKind(current.type, current.level).tone)}>{eventKind(current.type, current.level).title}</StatusBadge>
                            <Badge variant={current.level === 'error' ? 'destructive' : current.level === 'warn' ? 'secondary' : 'outline'}>{current.level}</Badge>
                            <span className="ml-auto text-xs text-muted-foreground">{relativeTime(current.at)}</span>
                        </div>
                        <div className="text-sm">
                            <code className="break-all text-xs text-muted-foreground">{current.type}</code>
                            {current.message ? <p className="mt-1 whitespace-pre-wrap break-words">{current.message}</p> : null}
                        </div>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-xs">{current.detail || 'No payload for this step.'}</pre>
                        <p className="text-xs text-muted-foreground">Step {Math.min(step + 1, trace.length)} of {trace.length}, oldest first. Newest 500 events only.</p>
                    </div>
                )}
            </Section>
        </>
    );
}

/* ------------------------------------------------------------------ cost anomalies */

export function CostAnomalyPanel({ byDay, currency }: { byDay: ReadonlyArray<DailySpend>; currency: string }) {
    const anomalies = useMemo(() => detectCostAnomalies(byDay), [byDay]);
    const largest = anomalies.reduce((max, entry) => Math.max(max, entry.excessUsd), 0);

    return (
        <Section
            id="obs-cost-anomalies"
            title="Cost anomalies"
            description="Daily spend against the mean of the previous seven reported days. A spike is at least 1.5× that baseline and $1 above it."
            action={<Badge variant="outline">{anomalies.length} flagged</Badge>}
        >
            {!byDay.length ? (
                <Notice tone="info" title="No daily spend reported">The cost API returned no daily rows for this period, so no anomaly can be computed.</Notice>
            ) : (
                <div className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Stat label="Reported days" value={byDay.length} />
                        <Stat label="Flagged days" value={anomalies.length} tone={anomalies.length ? 'warn' : 'ok'} />
                        <Stat label="Largest excess" value={anomalies.length ? new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(largest) : '—'} tone={anomalies.length ? 'warn' : 'plain'} />
                    </div>
                    {anomalies.length ? (
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full min-w-[34rem] text-sm">
                                <caption className="sr-only">Days whose spend is above the rolling baseline</caption>
                                <thead>
                                    <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                                        <th scope="col" className="px-3 py-2 font-medium">Day</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Spend</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Baseline</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Ratio</th>
                                        <th scope="col" className="px-3 py-2 font-medium">Excess</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {anomalies.map((entry) => (
                                        <tr key={entry.day} className="border-b last:border-0">
                                            <th scope="row" className="px-3 py-2 text-left font-medium"><FlameIcon className="mr-1 inline size-3.5 text-warning" aria-hidden="true" />{entry.day}</th>
                                            <td className="px-3 py-2 tabular-nums">{new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(entry.costUsd)}</td>
                                            <td className="px-3 py-2 tabular-nums text-muted-foreground">{new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(entry.baselineUsd)}</td>
                                            <td className="px-3 py-2 tabular-nums">{entry.ratio === null ? '—' : `${entry.ratio.toFixed(1)}×`}</td>
                                            <td className="px-3 py-2 tabular-nums">{new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(entry.excessUsd)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : byDay.length < 8 ? (
                        <Notice tone="info" title="Not enough days yet">A rolling baseline needs eight reported days (seven before the day being checked). {byDay.length} reported so far.</Notice>
                    ) : (
                        <Notice tone="ok" title="No spike above the baseline">No reported day in this period is at least 1.5× the previous seven-day mean and $1 above it.</Notice>
                    )}
                    <p className="text-xs text-muted-foreground">
                        Only the days the cost API reported are used; a day with no row is not counted as zero. Today may be partial. This is a spend observation, not a billing statement.
                    </p>
                </div>
            )}
        </Section>
    );
}
