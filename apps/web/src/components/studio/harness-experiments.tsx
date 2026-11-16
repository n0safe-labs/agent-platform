/** Harness A/B experiments and the usage audit. Both read the outcomes recorded through the harness API. */
import { useState } from 'react';
import { BarChart3Icon, DownloadIcon, FlaskConicalIcon, PlayIcon, SaveIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SwitchField, TextField, toast } from '@/components/app/kit';
import { downloadText, num, str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

type ExperimentReport = Awaited<ReturnType<typeof harnessApi.experimentReport>>;
type ExperimentAssignment = Awaited<ReturnType<typeof harnessApi.assignExperiment>>['assignments'][number];
type UsageReport = Awaited<ReturnType<typeof harnessApi.usage>>;

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const cost = (value: number) => `$${value.toFixed(4)}`;
const millis = (value: number | null) => (value === null ? '—' : `${Math.round(value)} ms`);

function ArmTable({ report }: { report: ExperimentReport }) {
    const rows = [
        { label: 'Jobs', control: String(report.arms.control.jobs), candidate: String(report.arms.candidate.jobs) },
        { label: 'Success', control: percent(report.arms.control.successRate), candidate: percent(report.arms.candidate.successRate) },
        { label: 'Median duration', control: millis(report.arms.control.medianDurationMs), candidate: millis(report.arms.candidate.medianDurationMs) },
        { label: 'Median cost', control: report.arms.control.medianCostUsd === null ? '—' : cost(report.arms.control.medianCostUsd), candidate: report.arms.candidate.medianCostUsd === null ? '—' : cost(report.arms.candidate.medianCostUsd) },
        { label: 'Eval score', control: report.arms.control.meanEvalScore === null ? '—' : report.arms.control.meanEvalScore.toFixed(1), candidate: report.arms.candidate.meanEvalScore === null ? '—' : report.arms.candidate.meanEvalScore.toFixed(1) },
        { label: 'Last outcome', control: report.arms.control.lastOutcomeAt ?? '—', candidate: report.arms.candidate.lastOutcomeAt ?? '—' },
    ];
    return (
        <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-left text-xs">
                <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                        <th className="px-2 py-1.5 font-medium">Metric</th>
                        <th className="px-2 py-1.5 font-medium">Control</th>
                        <th className="px-2 py-1.5 font-medium">Candidate</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.label} className="border-t">
                            <td className="px-2 py-1.5">{row.label}</td>
                            <td className="px-2 py-1.5">{row.control}</td>
                            <td className="px-2 py-1.5">{row.candidate}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** Configure the split, record outcomes against it, and read the guardrail verdict. */
export function HarnessExperimentPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [experimentKey, setExperimentKey] = useState(`${key}-ab`);
    const [candidateKey, setCandidateKey] = useState(key);
    const [candidateVersion, setCandidateVersion] = useState('');
    const [percentage, setPercentage] = useState('50');
    const [minSamples, setMinSamples] = useState('5');
    const [successDelta, setSuccessDelta] = useState('5');
    const [durationPct, setDurationPct] = useState('25');
    const [costPct, setCostPct] = useState('25');
    const [requireEval, setRequireEval] = useState(false);
    const [jobIds, setJobIds] = useState('');
    const [assignments, setAssignments] = useState<ExperimentAssignment[]>([]);
    const [outcomeJob, setOutcomeJob] = useState('');
    const [outcomeSuccess, setOutcomeSuccess] = useState(true);
    const [outcomeDuration, setOutcomeDuration] = useState('');
    const [outcomeCost, setOutcomeCost] = useState('');
    const [outcomeEval, setOutcomeEval] = useState('');
    const [report, setReport] = useState<ExperimentReport | null>(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    const experiment = { scope, key: experimentKey.trim() };

    const run = async (label: string, action: () => Promise<void>) => {
        setBusy(label);
        setError('');
        try {
            await action();
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy('');
        }
    };

    const save = () =>
        run('save', async () => {
            if (!experiment.key || !candidateKey.trim()) throw new Error('Name the experiment and the candidate document');
            const versionNumber = candidateVersion.trim() ? num(candidateVersion, 1) : undefined;
            await harnessApi.saveExperiment({
                scope,
                key: experiment.key,
                config: {
                    name: experiment.key,
                    control: { scope, key, version },
                    candidate: { scope, key: candidateKey.trim(), ...(versionNumber ? { version: versionNumber } : {}) },
                    percentage: num(percentage, 50),
                    guardrails: {
                        minSamplesPerVariant: num(minSamples, 5),
                        minSuccessRateDelta: num(successDelta, 5) / 100,
                        maxDurationRegressionPct: num(durationPct, 25),
                        maxCostRegressionPct: num(costPct, 25),
                        requireEvalScore: requireEval,
                    },
                },
            });
            toast.success('Experiment saved');
        });

    const assign = () =>
        run('assign', async () => {
            const ids = jobIds
                .split(/[\s,]+/)
                .map((entry) => entry.trim())
                .filter(Boolean);
            if (ids.length === 0) throw new Error('Add at least one job id');
            const result = await harnessApi.assignExperiment({ experiment, jobIds: ids });
            setAssignments(result.assignments);
        });

    const record = () =>
        run('record', async () => {
            const duration = num(outcomeDuration, -1);
            if (!outcomeJob.trim() || duration < 0) throw new Error('A job id and a non-negative duration are required');
            const evalScore = outcomeEval.trim() ? num(outcomeEval, 0) : null;
            const result = await harnessApi.recordExperiment({
                experiment,
                outcome: {
                    jobId: outcomeJob.trim(),
                    success: outcomeSuccess,
                    durationMs: duration,
                    costUsd: outcomeCost.trim() ? num(outcomeCost, 0) : 0,
                    evalScore,
                },
            });
            toast.success(`Recorded on variant ${result.outcome.variant}`);
            setOutcomeJob('');
        });

    const loadReport = () =>
        run('report', async () => {
            setReport(await harnessApi.experimentReport({ experiment }));
        });

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><FlaskConicalIcon className="size-4" /> A/B experiment</p>
            <p className="text-xs text-muted-foreground">
                The control is this version; the candidate is another stored harness. Job ids always land on the same arm, and outcomes are recorded on the experiment document.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Experiment key" value={experimentKey} onChange={setExperimentKey} hint="Stored as a harness-experiment document in this scope." />
                <TextField label="Candidate key" value={candidateKey} onChange={setCandidateKey} hint="The harness document that receives the candidate share." />
                <TextField label="Candidate version" type="number" value={candidateVersion} onChange={setCandidateVersion} hint="Blank reads the current version." />
                <TextField label="Candidate share (%)" type="number" value={percentage} onChange={setPercentage} hint="0 always picks the control; 100 always the candidate." />
                <TextField label="Min outcomes per arm" type="number" value={minSamples} onChange={setMinSamples} />
                <TextField label="Min success delta (%)" type="number" value={successDelta} onChange={setSuccessDelta} />
                <TextField label="Max duration regression (%)" type="number" value={durationPct} onChange={setDurationPct} />
                <TextField label="Max cost regression (%)" type="number" value={costPct} onChange={setCostPct} />
            </div>
            <SwitchField checked={requireEval} onChange={setRequireEval} label="Require eval scores" hint="The candidate must have scored runs and must not lose the mean score." />
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy !== ''} onClick={() => void save()}><SaveIcon /> {busy === 'save' ? 'Saving…' : 'Save experiment'}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== ''} onClick={() => void loadReport()}><BarChart3Icon /> {busy === 'report' ? 'Comparing…' : 'Report'}</Button>
            </div>
            {error ? <Notice tone="err" title="The experiment request failed">{error}</Notice> : null}

            <Field label="Assign job ids" hint="One per line or comma separated; duplicates are collapsed.">
                <Textarea value={jobIds} rows={2} className="font-mono text-xs" spellCheck={false} placeholder={'job-1\njob-2'} onChange={(event) => setJobIds(event.target.value)} />
            </Field>
            <Button type="button" size="sm" variant="ghost" className="w-fit" disabled={busy !== ''} onClick={() => void assign()}><PlayIcon /> {busy === 'assign' ? 'Assigning…' : 'Assign'}</Button>
            {assignments.length ? (
                <ul className="grid gap-1 text-xs">
                    {assignments.map((entry) => (
                        <li key={entry.jobId} className="rounded-md border px-2 py-1">
                            <span className="font-mono">{entry.jobId}</span> · bucket {entry.bucket} · <Badge variant={entry.variant === 'b' ? 'default' : 'secondary'}>{entry.variant === 'b' ? 'candidate' : 'control'}</Badge> · {entry.document.key}
                        </li>
                    ))}
                </ul>
            ) : null}

            <div className="grid gap-3 rounded-md border p-2 sm:grid-cols-2">
                <TextField label="Outcome job id" value={outcomeJob} onChange={setOutcomeJob} />
                <TextField label="Duration (ms)" type="number" value={outcomeDuration} onChange={setOutcomeDuration} />
                <TextField label="Cost (USD)" type="number" value={outcomeCost} onChange={setOutcomeCost} hint="Blank counts as zero." />
                <TextField label="Eval score (0–100)" type="number" value={outcomeEval} onChange={setOutcomeEval} hint="Blank records no score." />
                <SwitchField checked={outcomeSuccess} onChange={setOutcomeSuccess} label="The job succeeded" />
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy !== ''} onClick={() => void record()}>Record outcome</Button>
            </div>

            {report ? (
                <div className="grid gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={report.winner === 'candidate' ? 'default' : 'secondary'}>winner: {report.winner}</Badge>
                        <Badge variant="outline">{report.outcomes} outcomes</Badge>
                        <Badge variant={report.sufficient ? 'outline' : 'destructive'}>{report.sufficient ? 'enough data' : 'not enough data'}</Badge>
                    </div>
                    <ArmTable report={report} />
                    <ul className="grid gap-1">
                        {report.checks.map((check) => (
                            <li key={check.id} className={check.ok ? 'text-muted-foreground' : 'text-destructive'}>
                                {check.ok ? '✓' : '✕'} {check.label} — {check.detail}
                            </li>
                        ))}
                    </ul>
                    <ul className="grid gap-0.5 text-muted-foreground">
                        {report.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                    </ul>
                </div>
            ) : null}
        </section>
    );
}

/** Jobs, success, medians and last use per project and harness, with a CSV export. */
export function HarnessUsagePanel({ scope }: { scope: string }) {
    const [report, setReport] = useState<UsageReport | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            setReport(await harnessApi.usage({ scope }));
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const download = async () => {
        setBusy(true);
        setError('');
        try {
            const { csv } = await harnessApi.usageCsv({ scope });
            downloadText(`harness-usage-${scope}.csv`, csv, 'text/csv;charset=utf-8');
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><BarChart3Icon className="size-4" /> Usage audit</p>
            <p className="text-xs text-muted-foreground">Recorded harness runs in this scope, aggregated per project and harness. A/B outcomes are recorded automatically.</p>
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void load()}>{busy ? 'Loading…' : 'Load usage'}</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void download()}><DownloadIcon /> CSV</Button>
            </div>
            {error ? <Notice tone="err" title="Could not read usage">{error}</Notice> : null}
            {report ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                        <Badge variant="secondary">{report.totals.harnesses} harnesses</Badge>
                        <Badge variant="secondary">{report.totals.jobs} jobs</Badge>
                        <Badge variant="secondary">{percent(report.totals.successRate)} success</Badge>
                        <Badge variant="secondary">median {millis(report.totals.medianDurationMs)}</Badge>
                        <Badge variant="secondary">{cost(report.totals.totalCostUsd)} total</Badge>
                    </div>
                    {report.rows.length === 0 ? (
                        <p className="text-muted-foreground">No runs recorded in this scope yet.</p>
                    ) : (
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full text-left text-xs">
                                <thead className="bg-muted/50 text-muted-foreground">
                                    <tr>
                                        <th className="px-2 py-1.5 font-medium">Project</th>
                                        <th className="px-2 py-1.5 font-medium">Harness</th>
                                        <th className="px-2 py-1.5 font-medium">Jobs</th>
                                        <th className="px-2 py-1.5 font-medium">Success</th>
                                        <th className="px-2 py-1.5 font-medium">Median time</th>
                                        <th className="px-2 py-1.5 font-medium">Median cost</th>
                                        <th className="px-2 py-1.5 font-medium">Last used</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {report.rows.map((row) => (
                                        <tr key={`${row.project}:${row.harnessKey}`} className="border-t">
                                            <td className="px-2 py-1.5">{str(row.project)}</td>
                                            <td className="px-2 py-1.5 font-medium">{str(row.harnessKey)}</td>
                                            <td className="px-2 py-1.5">{row.jobs}</td>
                                            <td className="px-2 py-1.5">{percent(row.successRate)}</td>
                                            <td className="px-2 py-1.5">{millis(row.medianDurationMs)}</td>
                                            <td className="px-2 py-1.5">{row.medianCostUsd === null ? '—' : cost(row.medianCostUsd)}</td>
                                            <td className="px-2 py-1.5">{row.lastUsedAt ? row.lastUsedAt.slice(0, 19).replace('T', ' ') : '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            ) : null}
        </section>
    );
}
