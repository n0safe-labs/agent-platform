import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartNoAxesColumnIcon, CopyIcon, DownloadIcon, FlaskConicalIcon, GitCompareArrowsIcon, ListChecksIcon, PlayIcon, ShieldCheckIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Field, ListSkeleton, LoadingButton, Notice, Stat, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { downloadCsv, filterRuns, runOutcome, runsToCsv, type EvalRun, type OutcomeFilter, type RegressionReport } from './eval-runs';
import { EvalRunDialog, RegressionView } from './eval-run-detail';
import { SuiteValidationDialog } from './eval-suite-validation';
import { ExperimentReportDialog } from './eval-experiment-report';

interface Suite {
    key: string;
    scope: string;
    name?: string;
    cases: string[];
    version: number;
}
interface Case {
    key: string;
    scope: string;
    name?: string;
    checks: unknown[];
    version: number;
}
interface Experiment {
    key: string;
    scope: string;
    name?: string;
    suiteKey?: string | null;
    variants: Array<{ name: string }>;
}
interface SuiteRunResult {
    suiteKey: string;
    scope: string;
    jobs: Array<{ caseKey: string; jobId: string; created: boolean }>;
    skipped: Array<{ caseKey: string; reason: string }>;
}

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const runRef = (value: string): { scope: string; key: string } => {
    const cut = value.indexOf('|');
    return cut < 0 ? { scope: 'global', key: value } : { scope: value.slice(0, cut), key: value.slice(cut + 1) };
};

/** Eval suites, cases, recorded runs and the detail of one run with its baseline regression. */
export function EvalsTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState<EvalRun | null>(null);
    const [running, setRunning] = useState(false);
    const [suiteKey, setSuiteKey] = useState('');
    const [caseKey, setCaseKey] = useState('');
    const [repository, setRepository] = useState('');
    const [harness, setHarness] = useState('native-agent');
    const [model, setModel] = useState('');
    const [suiteFilter, setSuiteFilter] = useState('');
    const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
    const [validating, setValidating] = useState<Suite | null>(null);
    const [duplicating, setDuplicating] = useState<Case | null>(null);
    const [newKey, setNewKey] = useState('');
    const [reportKey, setReportKey] = useState('');
    const [comparing, setComparing] = useState(false);
    const [runA, setRunA] = useState('');
    const [runB, setRunB] = useState('');
    const [report, setReport] = useState<RegressionReport | null>(null);
    const [suiteRunning, setSuiteRunning] = useState(false);
    const [suiteTarget, setSuiteTarget] = useState('');
    const [suiteRun, setSuiteRun] = useState<SuiteRunResult | null>(null);
    const platform = scope.includes(':') ? scope.slice(0, scope.indexOf(':')) : 'github';
    const repositories = useQuery({ ...orpc.codeHost.repositories.queryOptions({ input: { platform } }), retry: false });
    const duplicate = useMutation(
        orpc.evals.duplicateCase.mutationOptions({
            onSuccess: async (data) => {
                await invalidateRouters(queryClient, 'evals');
                toast.success(`Eval case duplicated as ${String((data.case as unknown as { key: string }).key)}`);
                setDuplicating(null);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const launch = useMutation(
        orpc.evals.runCase.mutationOptions({
            onSuccess: (data) => {
                toast.success(`Eval job started: ${String((data.run as unknown as { jobId: string }).jobId)}`);
                setRunning(false);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const compare = useMutation(
        orpc.evals.compareRuns.mutationOptions({
            onSuccess: (data) => setReport(data.report as unknown as RegressionReport),
            onError: (error) => toast.error(error.message),
        }),
    );
    const suiteLaunch = useMutation(
        orpc.evals.runSuite.mutationOptions({
            onSuccess: async (data) => {
                const result = data.suite as unknown as SuiteRunResult;
                setSuiteRun(result);
                toast.success(`${result.jobs.filter((job) => job.created).length} eval job(s) started`);
                await invalidateRouters(queryClient, 'evals');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const suites = useQuery({ ...orpc.evals.listSuites.queryOptions({ input: { scope: scope === 'global' ? undefined : scope } }), retry: false });
    const cases = useQuery({ ...orpc.evals.listCases.queryOptions({ input: { scope: scope === 'global' ? undefined : scope } }), retry: false });
    const runs = useQuery({ ...orpc.evals.listRuns.queryOptions({ input: { scope: scope === 'global' ? undefined : scope } }), retry: false });
    const experiments = useQuery({ ...orpc.evals.listExperiments.queryOptions({ input: { scope: scope === 'global' ? undefined : scope } }), retry: false });

    if (suites.isLoading || cases.isLoading || runs.isLoading) return <ListSkeleton rows={4} />;
    if (suites.isError) return <Notice tone="err" title="Could not load eval suites">{suites.error.message}</Notice>;
    if (runs.isError) return <Notice tone="err" title="Could not load eval runs">{runs.error.message}</Notice>;

    const suiteList = list<Suite>(suites.data?.suites);
    const caseList = list<Case>(cases.data?.cases);
    const experimentList = list<Experiment>(experiments.data?.experiments);
    const runList = list<EvalRun>(runs.data?.runs).sort((left, right) => String(right.updatedAt ?? right.createdAt ?? '').localeCompare(String(left.updatedAt ?? left.createdAt ?? '')));
    const suitesWithRuns = [...new Set(runList.map((run) => run.suiteKey))];
    const visibleRuns = filterRuns(runList, { suiteKey: suiteFilter, outcome: outcomeFilter });
    const filtered = visibleRuns.length !== runList.length;

    return (
        <div className="grid gap-4">
            <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="Suites" value={suiteList.length} />
                <Stat label="Cases" value={caseList.length} />
                <Stat label="Recorded runs" value={runList.length} />
                <Stat label="Passing" value={runList.filter((run) => runOutcome(run) === 'pass').length} tone={runList.length > 0 && runList.every((run) => runOutcome(run) === 'pass') ? 'ok' : 'warn'} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={!suiteList.length} onClick={() => { setSuiteKey(suiteList[0]?.key ?? ''); setCaseKey(suiteList[0]?.cases[0] ?? ''); setRunning(true); }}><PlayIcon />Run a case</Button>
                <Button size="sm" variant="outline" disabled={!suiteList.length} onClick={() => { setSuiteTarget(suiteList[0]?.key ?? ''); setSuiteRun(null); setSuiteRunning(true); }}><ListChecksIcon />Run suite</Button>
                <Button size="sm" variant="outline" disabled={runList.length < 2} onClick={() => { setReport(null); setRunA(`${runList[0]?.scope}|${runList[0]?.key}`); setRunB(`${runList[1]?.scope}|${runList[1]?.key}`); setComparing(true); }}><GitCompareArrowsIcon />Compare runs</Button>
                <p className="text-xs text-muted-foreground">Each case starts an ordinary agent job; a suite run starts one job per case.</p>
            </div>
            {!suiteList.length ? (
                <EmptyState icon={<FlaskConicalIcon />} title="No eval suite yet">
                    Store a <code>eval-suite</code> document that names its cases, then record runs from agent jobs. The score is computed from the cases&apos; declarative checks.
                </EmptyState>
            ) : (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Suites</h3>
                    {suiteList.map((suite) => (
                        <div key={`${suite.scope}:${suite.key}`} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
                            <div className="min-w-0 flex-1">
                                <p className="truncate">{suite.name || suite.key}</p>
                                <p className="truncate text-xs text-muted-foreground">{suite.scope} · v{suite.version} · {suite.cases.length} cases</p>
                            </div>
                            <Badge variant="secondary">{suite.cases.length} cases</Badge>
                            <Button size="sm" variant="outline" onClick={() => setValidating(suite)}><ShieldCheckIcon /> Validate</Button>
                        </div>
                    ))}
                </section>
            )}
            {caseList.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Cases</h3>
                    {caseList.map((entry) => (
                        <div key={`${entry.scope}:${entry.key}`} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
                            <div className="min-w-0 flex-1">
                                <p className="truncate">{entry.name || entry.key}</p>
                                <p className="truncate text-xs text-muted-foreground">{entry.key} · v{entry.version} · {entry.checks.length} checks</p>
                            </div>
                            {canWrite ? (
                                <Button size="sm" variant="outline" onClick={() => { setDuplicating(entry); setNewKey(`${entry.key}-copy`); }}>
                                    <CopyIcon /> Duplicate
                                </Button>
                            ) : null}
                        </div>
                    ))}
                </section>
            ) : null}
            {experimentList.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Experiments</h3>
                    {experimentList.map((experiment) => (
                        <div key={`${experiment.scope}:${experiment.key}`} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
                            <div className="min-w-0 flex-1">
                                <p className="truncate">{experiment.name || experiment.key}</p>
                                <p className="truncate text-xs text-muted-foreground">{experiment.variants.length} variants · {experiment.suiteKey || 'no suite'}</p>
                            </div>
                            <Button size="sm" variant="outline" onClick={() => setReportKey(experiment.key)}><ChartNoAxesColumnIcon /> Report</Button>
                        </div>
                    ))}
                    <p className="text-xs text-muted-foreground">Experiment definitions live in the A/B tab; the report aggregates every recorded run.</p>
                </section>
            ) : null}
            {runList.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Recorded runs</h3>
                    <div className="flex flex-wrap items-center gap-2">
                        <select aria-label="Filter runs by suite" className="h-8 rounded-md border bg-background px-2 text-sm" value={suiteFilter} onChange={(event) => setSuiteFilter(event.target.value)}>
                            <option value="">All suites</option>
                            {suitesWithRuns.map((key) => <option key={key} value={key}>{suiteList.find((suite) => suite.key === key)?.name || key}</option>)}
                        </select>
                        <select aria-label="Filter runs by result" className="h-8 rounded-md border bg-background px-2 text-sm" value={outcomeFilter} onChange={(event) => setOutcomeFilter(event.target.value as OutcomeFilter)}>
                            <option value="all">All results</option>
                            <option value="pass">Passing</option>
                            <option value="fail">Failing</option>
                        </select>
                        {filtered ? <span className="text-xs text-muted-foreground">{visibleRuns.length} of {runList.length} runs</span> : null}
                        <Button size="sm" variant="outline" disabled={!visibleRuns.length} onClick={() => downloadCsv(`eval-runs-${new Date().toISOString().slice(0, 10)}.csv`, runsToCsv(visibleRuns))}>
                            <DownloadIcon /> Export CSV
                        </Button>
                    </div>
                    {!visibleRuns.length ? (
                        <EmptyState title="No run matches these filters">Clear the suite or result filter to see the other runs.</EmptyState>
                    ) : visibleRuns.slice(0, 50).map((run) => {
                        const outcome = runOutcome(run);
                        return (
                            <button
                                key={`${run.scope}:${run.key}`}
                                type="button"
                                className="flex w-full flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                onClick={() => setSelected(run)}
                            >
                                <div className="min-w-0 flex-1">
                                    <p className="truncate">{run.suiteKey}{run.caseKey ? `/${run.caseKey}` : ''} · {run.key}</p>
                                    <p className="truncate text-xs text-muted-foreground">
                                        {run.scope}{run.updatedAt ? ` · ${relativeTime(run.updatedAt)}` : ''}{run.harness ? ` · ${run.harness}` : ''}{run.variant ? ` · ${run.variant}` : ''}
                                    </p>
                                </div>
                                {typeof run.summary?.score === 'number' ? <Badge variant={outcome === 'pass' ? 'success' : 'destructive'}>{Math.round(run.summary.score * 100)}%</Badge> : <Badge variant="secondary">unscored</Badge>}
                            </button>
                        );
                    })}
                    {visibleRuns.length > 50 ? <p className="text-xs text-muted-foreground">Showing the 50 most recent of {visibleRuns.length} matching runs.</p> : null}
                </section>
            ) : null}
            {selected ? <EvalRunDialog run={selected} canWrite={canWrite} onClose={() => setSelected(null)} /> : null}
            {validating ? <SuiteValidationDialog scope={scope} suiteKey={validating.key} onClose={() => setValidating(null)} /> : null}
            {reportKey ? <ExperimentReportDialog scope={scope} experimentKey={reportKey} onClose={() => setReportKey('')} /> : null}
            <Dialog open={Boolean(duplicating)} onOpenChange={(open) => { if (!open) setDuplicating(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Duplicate eval case</DialogTitle>
                        <DialogDescription>The checks and settings are copied to a new key. An existing key is never overwritten.</DialogDescription>
                    </DialogHeader>
                    <Field label="New key" htmlFor="eval-duplicate-key" hint={duplicating ? `Source: ${duplicating.key} v${duplicating.version}` : undefined}>
                        <Input id="eval-duplicate-key" value={newKey} onChange={(event) => setNewKey(event.target.value)} />
                    </Field>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setDuplicating(null)}>Cancel</Button>
                        <LoadingButton loading={duplicate.isPending} disabled={!newKey.trim() || newKey.trim() === duplicating?.key} onClick={() => duplicate.mutate({ scope: scope === 'global' ? undefined : scope, key: duplicating?.key ?? '', newKey: newKey.trim() })}>
                            Duplicate
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={running} onOpenChange={setRunning}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Run an eval case</DialogTitle>
                        <DialogDescription>The case runs as a normal agent job; its output is scored later against the case checks.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Suite" htmlFor="eval-suite">
                            <select id="eval-suite" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={suiteKey} onChange={(event) => { const next = suiteList.find((suite) => suite.key === event.target.value); setSuiteKey(event.target.value); setCaseKey(next?.cases[0] ?? ''); }}>
                                {suiteList.map((suite) => <option key={`${suite.scope}:${suite.key}`} value={suite.key}>{suite.name || suite.key}</option>)}
                            </select>
                        </Field>
                        <Field label="Case" htmlFor="eval-case">
                            <select id="eval-case" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={caseKey} onChange={(event) => setCaseKey(event.target.value)}>
                                {(suiteList.find((suite) => suite.key === suiteKey)?.cases ?? []).map((key) => <option key={key} value={key}>{caseList.find((entry) => entry.key === key)?.name || key}</option>)}
                            </select>
                        </Field>
                        <Field label="Repository" htmlFor="eval-repository">
                            <select id="eval-repository" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={repository || repositories.data?.repositories[0]?.fullName || ''} onChange={(event) => setRepository(event.target.value)}>
                                {(repositories.data?.repositories ?? []).map((repo) => <option key={repo.fullName} value={repo.fullName}>{repo.fullName}</option>)}
                            </select>
                        </Field>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label="Harness" htmlFor="eval-harness"><Input id="eval-harness" value={harness} onChange={(event) => setHarness(event.target.value)} /></Field>
                            <Field label="Model" htmlFor="eval-model" hint="Optional provider model id."><Input id="eval-model" value={model} onChange={(event) => setModel(event.target.value)} /></Field>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setRunning(false)}>Cancel</Button>
                        <LoadingButton loading={launch.isPending} disabled={!suiteKey || !caseKey || !(repository || repositories.data?.repositories[0]?.fullName)} onClick={() => launch.mutate({ suiteKey, caseKey, harness, model: model.trim() || null, scope: scope === 'global' ? undefined : scope, target: { repositoryFullName: repository || repositories.data?.repositories[0]?.fullName || '', sourcePlugin: platform } })}>Start job</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={suiteRunning} onOpenChange={(open) => { setSuiteRunning(open); if (!open) setSuiteRun(null); }}>
                <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Run a whole suite</DialogTitle>
                        <DialogDescription>One agent job per case. Jobs are idempotent per case, harness and model, so a retry reuses an existing job.</DialogDescription>
                    </DialogHeader>
                    {suiteRun ? (
                        <div className="grid gap-3 text-sm">
                            <p className="font-medium">{suiteRun.suiteKey} · {suiteRun.jobs.length} job(s), {suiteRun.skipped.length} skipped</p>
                            <ul className="grid gap-1">
                                {suiteRun.jobs.map((job) => (
                                    <li key={job.caseKey} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5">
                                        <span className="truncate font-mono text-xs">{job.caseKey}</span>
                                        <span className="flex items-center gap-2 text-xs text-muted-foreground">
                                            <span className="truncate font-mono">{job.jobId}</span>
                                            <Badge variant={job.created ? 'success' : 'secondary'}>{job.created ? 'started' : 'reused'}</Badge>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                            {suiteRun.skipped.length ? (
                                <Notice tone="warn" title="Skipped cases">
                                    {suiteRun.skipped.map((entry) => `${entry.caseKey}: ${entry.reason}`).join(' · ')}
                                </Notice>
                            ) : null}
                        </div>
                    ) : (
                        <div className="grid gap-4">
                            <Field label="Suite" htmlFor="suite-run-suite">
                                <select id="suite-run-suite" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={suiteTarget} onChange={(event) => setSuiteTarget(event.target.value)}>
                                    {suiteList.map((suite) => <option key={`${suite.scope}:${suite.key}`} value={suite.key}>{suite.name || suite.key} · {suite.cases.length} cases</option>)}
                                </select>
                            </Field>
                            <Field label="Repository" htmlFor="suite-run-repository">
                                <select id="suite-run-repository" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={repository || repositories.data?.repositories[0]?.fullName || ''} onChange={(event) => setRepository(event.target.value)}>
                                    {(repositories.data?.repositories ?? []).map((repo) => <option key={repo.fullName} value={repo.fullName}>{repo.fullName}</option>)}
                                </select>
                            </Field>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Field label="Harness" htmlFor="suite-run-harness"><Input id="suite-run-harness" value={harness} onChange={(event) => setHarness(event.target.value)} /></Field>
                                <Field label="Model" htmlFor="suite-run-model" hint="Optional provider model id."><Input id="suite-run-model" value={model} onChange={(event) => setModel(event.target.value)} /></Field>
                            </div>
                            <Notice tone="warn" title={`Start ${suiteList.find((suite) => suite.key === suiteTarget)?.cases.length ?? 0} job(s)?`}>
                                This starts a real agent job for every case in the suite. Missing case definitions are skipped and reported.
                            </Notice>
                        </div>
                    )}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => { setSuiteRunning(false); setSuiteRun(null); }}>{suiteRun ? 'Close' : 'Cancel'}</Button>
                        {suiteRun ? null : (
                            <LoadingButton
                                loading={suiteLaunch.isPending}
                                disabled={!suiteTarget || !harness.trim() || !(repository || repositories.data?.repositories[0]?.fullName)}
                                onClick={() => suiteLaunch.mutate({ suiteKey: suiteTarget, harness: harness.trim(), model: model.trim() || null, scope: scope === 'global' ? undefined : scope, target: { repositoryFullName: repository || repositories.data?.repositories[0]?.fullName || '', sourcePlugin: platform } })}
                            >
                                Start suite
                            </LoadingButton>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={comparing} onOpenChange={(open) => { setComparing(open); if (!open) setReport(null); }}>
                <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>Compare two eval runs</DialogTitle>
                        <DialogDescription>A is the current run; B is the baseline it is compared against. Either run can come from any suite.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-3">
                        <Field label="Current run (A)" htmlFor="eval-run-a">
                            <select id="eval-run-a" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={runA} onChange={(event) => { setRunA(event.target.value); setReport(null); }}>
                                {runList.map((run) => <option key={`${run.scope}|${run.key}`} value={`${run.scope}|${run.key}`}>{run.suiteKey}{run.caseKey ? `/${run.caseKey}` : ''} · {run.key} · {run.scope}</option>)}
                            </select>
                        </Field>
                        <Field label="Baseline run (B)" htmlFor="eval-run-b">
                            <select id="eval-run-b" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={runB} onChange={(event) => { setRunB(event.target.value); setReport(null); }}>
                                {runList.map((run) => <option key={`${run.scope}|${run.key}`} value={`${run.scope}|${run.key}`}>{run.suiteKey}{run.caseKey ? `/${run.caseKey}` : ''} · {run.key} · {run.scope}</option>)}
                            </select>
                        </Field>
                        {report ? <RegressionView report={report} /> : <p className="text-xs text-muted-foreground">Choose two stored runs, then compare their per-case scores.</p>}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setComparing(false)}>Close</Button>
                        <LoadingButton loading={compare.isPending} disabled={!runA || !runB || runA === runB} onClick={() => compare.mutate({ a: runRef(runA), b: runRef(runB) })}>
                            Compare
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
