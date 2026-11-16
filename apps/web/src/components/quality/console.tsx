import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BugIcon, CheckIcon, ClipboardCheckIcon, CopyIcon, DnaIcon, FlaskConicalIcon, ShieldCheckIcon, UploadIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, ListSkeleton, Notice, PageHeader, SelectField, Stat, StatusBadge, TextField, toast, type Tone } from '@/components/app/kit';
import { ScoreTrend } from '@/components/quality/trend';
import { QualityFleet } from '@/components/observability/quality-fleet';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import {
    EMPTY_PROOF,
    adversarialChecks,
    analyseImpact,
    assessProof,
    coverageGaps,
    draftTest,
    flakyIndex,
    mutationTargets,
    parseCoverage,
    proofStorageKey,
    type CoverageGap,
    type FlakyEntry,
    type ProofEvidence,
    type TestCandidate,
} from '@/lib/quality';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';

type Outputs = InferContractRouterOutputs<AppContract>;
type RepositoryConfig = Outputs['agentJobs']['listRepositories']['repositories'][number];

const EMPTY_EVENTS: JobEvent[] = [];
const CONFIDENCE_TONE: Record<TestCandidate['confidence'], Tone> = { likely: 'ok', possible: 'warn', unverified: 'plain' };
const GAP_TONE: Record<CoverageGap['status'], Tone> = { pass: 'ok', below: 'err', missing: 'warn' };
const FLAKY_TONE: Record<FlakyEntry['verdict'], Tone> = { flaky: 'err', 'repeated-failure': 'warn', 'single-failure': 'plain', stable: 'ok' };

const readProof = (jobId: string): ProofEvidence => {
    try {
        const raw = window.localStorage.getItem(proofStorageKey(jobId));
        if (!raw) return EMPTY_PROOF;
        const parsed = JSON.parse(raw) as Partial<ProofEvidence>;
        return {
            beforeCommand: typeof parsed.beforeCommand === 'string' ? parsed.beforeCommand : '',
            beforeOutput: typeof parsed.beforeOutput === 'string' ? parsed.beforeOutput : '',
            afterCommand: typeof parsed.afterCommand === 'string' ? parsed.afterCommand : '',
            afterOutput: typeof parsed.afterOutput === 'string' ? parsed.afterOutput : '',
        };
    } catch {
        return EMPTY_PROOF;
    }
};

const saveProof = (jobId: string, evidence: ProofEvidence) => {
    try {
        window.localStorage.setItem(proofStorageKey(jobId), JSON.stringify(evidence));
    } catch {
        // A blocked storage quota must not lose the evidence already on screen.
    }
};

function copyText(text: string) {
    if (!navigator.clipboard) {
        toast.error('The clipboard is blocked. Select the text instead.');
        return;
    }
    return navigator.clipboard.writeText(text).catch(() => toast.error('The clipboard is blocked. Select the text instead.'));
}

export function QualityConsole() {
    const { isMember } = useAuth();
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const ready = mounted && isMember;

    const [repository, setRepository] = useState('');
    const [jobId, setJobId] = useState('');
    const [coverageText, setCoverageText] = useState('');
    const [threshold, setThreshold] = useState(80);
    const [pasted, setPasted] = useState('');
    const [synthPath, setSynthPath] = useState('');
    const [evidence, setEvidence] = useState<ProofEvidence>(EMPTY_PROOF);
    const [reviewed, setReviewed] = useState<Record<string, boolean>>({});

    const configs = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const jobsQuery = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { ...(repository ? { repositoryFullName: repository } : {}), limit: 30 } }),
        enabled: ready,
        refetchInterval: 30_000,
    });
    const jobs = jobsQuery.data?.jobs ?? [];
    const selectedJob = jobs.find((job) => job.id === jobId) ?? null;
    const eventsQuery = useQuery({
        ...orpc.agentJobs.events.queryOptions({ input: { jobId, limit: 500, tail: true } }),
        enabled: ready && Boolean(jobId),
        refetchInterval: 30_000,
    });
    const events = eventsQuery.data?.events ?? EMPTY_EVENTS;

    const repoOptions = useMemo(() => {
        const names = new Set<string>();
        for (const config of (configs.data?.repositories ?? []) as RepositoryConfig[]) names.add(config.repositoryFullName);
        for (const job of jobs) names.add(job.repositoryFullName);
        return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name }));
    }, [configs.data, jobs]);

    useEffect(() => {
        if (jobsQuery.isFetching) return;
        if (!jobs.length) {
            if (jobId) setJobId('');
            return;
        }
        if (!jobs.some((job) => job.id === jobId)) setJobId(jobs[0].id);
    }, [jobs, jobsQuery.isFetching, jobId]);

    useEffect(() => {
        setEvidence(readProof(jobId));
        setReviewed({});
    }, [jobId]);

    const impact = useMemo(() => analyseImpact(events), [events]);
    const coverage = useMemo(() => parseCoverage(coverageText), [coverageText]);
    const safeThreshold = Number.isFinite(threshold) ? Math.max(0, Math.min(100, threshold)) : 80;
    const gaps = useMemo(() => coverageGaps(impact.files.filter((file) => file.status !== 'deleted').map((file) => file.path), coverage.files, safeThreshold), [impact.files, coverage.files, safeThreshold]);
    const flaky = useMemo(() => flakyIndex(events), [events]);
    const draft = useMemo(() => draftTest(pasted, synthPath), [pasted, synthPath]);
    const mutations = useMemo(() => mutationTargets(impact.files.map((file) => file.path), pasted), [impact.files, pasted]);
    const proof = assessProof(evidence);
    const checks = adversarialChecks({
        changedFiles: impact.files.map((file) => file.path),
        gaps,
        candidates: impact.candidates,
        flaky,
        proof,
        mutations,
    });
    const failingRun = flaky.runs.find((run) => run.failed > 0) ?? null;
    const passingRun = [...flaky.runs].reverse().find((run) => run.failed === 0 && run.passed > 0) ?? null;

    const updateProof = (patch: Partial<ProofEvidence>) => {
        setEvidence((previous) => {
            const next = { ...previous, ...patch };
            saveProof(jobId, next);
            return next;
        });
    };

    const changeRepository = (value: string) => {
        setRepository(value);
        setJobId('');
    };

    const readCoverageFile = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > 2_000_000) {
            toast.error('That report is over 2 MB. Paste the part you need instead.');
            return;
        }
        try {
            setCoverageText(await file.text());
        } catch {
            toast.error('Could not read that file.');
        }
    };

    const loadProblem = configs.isError || jobsQuery.isError || eventsQuery.isError;

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Quality console"
                description="What a change should test, what the coverage report really says, and whether a fix has evidence. Every answer is derived from the job’s own events or from text you paste: nothing is executed here."
            />

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><FlaskConicalIcon className="size-5 text-primary" />Choose the evidence</CardTitle>
                    <CardDescription>A repository narrows the jobs. A job brings its changed files, test commands and failure output.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2">
                    <SelectField
                        label="Repository"
                        value={repository}
                        options={repoOptions}
                        onChange={changeRepository}
                        clearLabel="All repositories"
                        placeholder={configs.isLoading ? 'Loading…' : 'Choose a repository…'}
                        hint={configs.data?.repositories.length ? `${configs.data.repositories.length} configured project${configs.data.repositories.length === 1 ? '' : 's'}.` : 'No project is configured; recent jobs can still be chosen.'}
                    />
                    <SelectField
                        label="Job"
                        value={jobId}
                        options={jobs.map((job) => ({ value: job.id, label: `${job.sourceRef || job.id.slice(0, 8)} — ${job.issueTitle || 'untitled'}` }))}
                        onChange={(value) => setJobId(value)}
                        placeholder={jobsQuery.isLoading ? 'Loading…' : jobs.length ? 'Choose a job…' : 'No job found'}
                        disabled={!jobs.length}
                        hint={selectedJob ? `${selectedJob.repositoryFullName} · ${selectedJob.state} · ${relativeTime(selectedJob.createdAt)}` : 'The newest 30 jobs for the chosen repository.'}
                    />
                    {loadProblem ? (
                        <Notice tone="err" title="Some evidence could not be loaded" className="md:col-span-2">
                            {configs.error?.message ?? jobsQuery.error?.message ?? eventsQuery.error?.message}
                        </Notice>
                    ) : null}
                    {!ready ? <Notice tone="info" className="md:col-span-2">Sign in as a member to read jobs and their events.</Notice> : null}
                    {ready && !jobsQuery.isLoading && !jobs.length ? (
                        <Notice tone="info" title="No job to analyse" className="md:col-span-2">
                            Start a job or choose another repository. The console only shows what the selected job recorded.
                        </Notice>
                    ) : null}
                    {selectedJob ? (
                        <p className="text-xs text-muted-foreground md:col-span-2">
                            {events.length} event{events.length === 1 ? '' : 's'} loaded{eventsQuery.isFetching ? ' · refreshing' : ''}. The console reads the newest 500 events, so a truncated history can hide older test runs.
                        </p>
                    ) : null}
                </CardContent>
            </Card>

            {!ready || jobsQuery.isLoading ? <ListSkeleton rows={2} /> : null}

            <Tabs defaultValue="impact">
                <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
                    <TabsList className="w-max">
                        <TabsTrigger value="impact">Test impact</TabsTrigger>
                        <TabsTrigger value="coverage">Coverage gate</TabsTrigger>
                        <TabsTrigger value="synthesis">Test drafts</TabsTrigger>
                        <TabsTrigger value="mutation">Mutation plan</TabsTrigger>
                        <TabsTrigger value="flaky">Flaky index</TabsTrigger>
                        <TabsTrigger value="trend">Score trend</TabsTrigger>
                        <TabsTrigger value="fleet">Fleet</TabsTrigger>
                        <TabsTrigger value="proof">Proof of fix</TabsTrigger>
                        <TabsTrigger value="review">Adversarial review</TabsTrigger>
                    </TabsList>
                </div>

                <TabsContent value="impact" className="pt-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Stat label="Changed files" value={impact.files.length} tone={impact.files.length ? 'info' : 'plain'} />
                        <Stat label="Candidate tests" value={impact.candidates.length} tone={impact.candidates.length ? 'ok' : 'warn'} />
                        <Stat label="Changed test files" value={impact.changedTests.length} />
                    </div>
                    <div className="mt-4 grid gap-6">
                        <section className="grid gap-3">
                            <h2 className="text-lg font-semibold tracking-tight">Changed files</h2>
                            <p className="text-sm text-muted-foreground">Publication changes are authoritative. Files the agent edited but never published are inferred from its tool calls.</p>
                            {!impact.files.length ? (
                                <EmptyState icon={<ClipboardCheckIcon />} title="No changed files in these events">The job may not have edited anything, or the relevant events are outside the newest 500.</EmptyState>
                            ) : (
                                <div className="overflow-x-auto rounded-md border">
                                    <Table>
                                        <TableHeader><TableRow><TableHead>File</TableHead><TableHead>Change</TableHead><TableHead>Evidence</TableHead><TableHead className="text-right">+ / −</TableHead></TableRow></TableHeader>
                                        <TableBody>
                                            {impact.files.map((file) => (
                                                <TableRow key={`${file.repository}:${file.path}`}>
                                                    <TableCell className="max-w-[36rem] break-words font-mono text-xs">
                                                        {file.path}
                                                        <span className="block font-sans text-muted-foreground">{file.repository || 'repository not stated'}</span>
                                                    </TableCell>
                                                    <TableCell><StatusBadge tone={file.status === 'deleted' ? 'err' : file.status === 'added' ? 'ok' : 'plain'}>{file.status}</StatusBadge></TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">{file.source}</TableCell>
                                                    <TableCell className="text-right font-mono text-xs tabular-nums">{file.additions || file.deletions ? `+${file.additions} / −${file.deletions}` : '—'}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                        </section>

                        <section className="grid gap-3">
                            <h2 className="text-lg font-semibold tracking-tight">Candidate tests</h2>
                            <p className="text-sm text-muted-foreground">These are naming heuristics, not a search of the checkout. Confirm each file exists before running it.</p>
                            {!impact.candidates.length ? (
                                <EmptyState icon={<BugIcon />} title="No candidate test by convention">A changed source file may still have a test with another name. Search the checkout or add one.</EmptyState>
                            ) : (
                                <div className="overflow-x-auto rounded-md border">
                                    <Table>
                                        <TableHeader><TableRow><TableHead>Test</TableHead><TableHead>For</TableHead><TableHead>Confidence</TableHead><TableHead>Why</TableHead></TableRow></TableHeader>
                                        <TableBody>
                                            {impact.candidates.slice(0, 40).map((candidate) => (
                                                <TableRow key={`${candidate.forFile}:${candidate.path}`}>
                                                    <TableCell className="max-w-[28rem] break-words font-mono text-xs">{candidate.path}</TableCell>
                                                    <TableCell className="max-w-[24rem] break-words font-mono text-xs text-muted-foreground">{candidate.forFile}</TableCell>
                                                    <TableCell><StatusBadge tone={CONFIDENCE_TONE[candidate.confidence]}>{candidate.confidence}</StatusBadge></TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">{candidate.reason}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )}
                            {impact.candidates.length > 40 ? <p className="text-xs text-muted-foreground">Showing the 40 most likely of {impact.candidates.length} candidates.</p> : null}
                            {impact.unverifiedSources.length ? <Notice tone="warn" title="No conventional test for some source files">{impact.unverifiedSources.slice(0, 8).join(', ')}{impact.unverifiedSources.length > 8 ? '…' : ''}</Notice> : null}
                        </section>
                    </div>
                </TabsContent>

                <TabsContent value="coverage" className="pt-4">
                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
                        <Field label="Paste or upload a coverage report" hint="lcov (SF:/DA:), Istanbul coverage-summary JSON, the text table, or a Go coverage line.">
                            <div className="grid gap-2">
                                <Textarea
                                    rows={10}
                                    value={coverageText}
                                    aria-label="Coverage report text"
                                    placeholder={'SF:src/checkout.ts\nLF:20\nLH:18\nend_of_record'}
                                    className="font-mono text-xs"
                                    onChange={(event) => setCoverageText(event.target.value)}
                                />
                                <div className="flex flex-wrap items-center gap-2">
                                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
                                        <UploadIcon className="size-4" aria-hidden="true" />Upload a report
                                        <input
                                            type="file"
                                            accept=".json,.info,.lcov,.txt,.log,.out"
                                            className="sr-only"
                                            onChange={(event) => void readCoverageFile(event.target.files?.[0])}
                                        />
                                    </label>
                                    <Button type="button" variant="outline" size="sm" disabled={!coverageText} onClick={() => setCoverageText('')}>Clear</Button>
                                    <span className="text-xs text-muted-foreground">Read in the browser; nothing is uploaded.</span>
                                </div>
                            </div>
                        </Field>
                        <div className="grid content-start gap-3">
                            <TextField label="Line coverage gate (%)" type="number" min={0} max={100} value={String(threshold)} onChange={(value) => setThreshold(Number(value))} />
                            <Stat label="Report format" value={coverage.format === 'none' ? 'not recognised' : coverage.format} tone={coverage.format === 'none' ? 'warn' : 'info'} />
                            <Stat label="Overall lines" value={coverage.total?.pct === null || coverage.total?.pct === undefined ? '—' : `${coverage.total.pct}%`} tone={coverage.total?.pct !== null && coverage.total?.pct !== undefined && coverage.total.pct < safeThreshold ? 'err' : 'ok'} />
                            <Stat label="Changed files measured" value={`${gaps.filter((gap) => gap.status !== 'missing').length} / ${gaps.length}`} />
                        </div>
                    </div>
                    {coverage.warnings.length ? <div className="mt-4 grid gap-2">{coverage.warnings.map((warning) => <Notice key={warning} tone="warn">{warning}</Notice>)}</div> : null}
                    <section className="mt-6 grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">Changed-file gaps</h2>
                        <p className="text-sm text-muted-foreground">A file absent from the report is unknown, not covered. Test files and non-code files are not gated.</p>
                        {!gaps.length ? (
                            <EmptyState icon={<DnaIcon />} title={coverage.format === 'none' ? 'Paste a report to see the gate' : 'No changed source file to measure'}>A source change with a report will appear here.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Changed file</TableHead><TableHead>Lines</TableHead><TableHead>Gap</TableHead><TableHead>Match</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {gaps.map((gap) => (
                                            <TableRow key={gap.file}>
                                                <TableCell className="max-w-[32rem] break-words font-mono text-xs">{gap.file}{gap.matchedPath && gap.matchedPath !== gap.file ? <span className="block text-muted-foreground">{gap.matchedPath}</span> : null}</TableCell>
                                                <TableCell className="tabular-nums">{gap.pct === null ? '—' : `${gap.pct}%`}</TableCell>
                                                <TableCell className="tabular-nums">{gap.delta === null ? '—' : `−${gap.delta} pp`}</TableCell>
                                                <TableCell><StatusBadge tone={gap.match === 'basename' ? 'warn' : 'plain'}>{gap.match}</StatusBadge></TableCell>
                                                <TableCell><StatusBadge tone={GAP_TONE[gap.status]}>{gap.status}</StatusBadge></TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                        {gaps.length ? (
                            <Notice tone={gaps.some((gap) => gap.status === 'below') ? 'err' : gaps.some((gap) => gap.status === 'missing') ? 'warn' : 'ok'} title={gaps.some((gap) => gap.status === 'below') ? 'Gate not met' : gaps.some((gap) => gap.status === 'missing') ? 'Gate incomplete' : 'Gate met'}>
                                {gaps.filter((gap) => gap.status === 'below').length} below {safeThreshold}% · {gaps.filter((gap) => gap.status === 'missing').length} not found in the report · {gaps.filter((gap) => gap.status === 'pass').length} passing.
                            </Notice>
                        ) : null}
                    </section>
                </TabsContent>

                <TabsContent value="synthesis" className="pt-4">
                    <div className="grid gap-4 lg:grid-cols-2">
                        <div className="grid gap-3">
                            <TextField label="File path (optional)" value={synthPath} placeholder="src/checkout/total.ts" onChange={setSynthPath} hint="Used for the draft’s file name, module import and language." />
                            <Field label="Paste a function or a diff" hint="Only added lines of a diff are read. No test is executed and no expected value is invented.">
                                <Textarea rows={14} value={pasted} aria-label="Function or diff to draft a test for" placeholder={'export function total(lines: Line[], taxRate: number) {\n    …\n}'} className="font-mono text-xs" onChange={(event) => setPasted(event.target.value)} />
                            </Field>
                        </div>
                        <Card className="h-fit">
                            <CardHeader>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div>
                                        <CardTitle className="flex items-center gap-2"><FlaskConicalIcon className="size-4" />{draft.fileName}</CardTitle>
                                        <CardDescription>{draft.subject} · {draft.language}</CardDescription>
                                    </div>
                                    <Button type="button" variant="outline" size="sm" disabled={!pasted.trim()} onClick={() => void copyText(draft.content)}><CopyIcon />Copy draft</Button>
                                </div>
                            </CardHeader>
                            <CardContent className="grid gap-3">
                                {pasted.trim() ? (
                                    <>
                                        <pre className="max-h-[28rem] overflow-auto rounded-md bg-muted p-3 text-xs leading-relaxed"><code>{draft.content}</code></pre>
                                        <ul className="grid gap-1 text-xs text-muted-foreground">{draft.notes.map((note) => <li key={note}>· {note}</li>)}</ul>
                                    </>
                                ) : (
                                    <EmptyState icon={<FlaskConicalIcon />} title="Paste a function or a diff">The draft appears here. It is a local template, not a generated suite.</EmptyState>
                                )}
                            </CardContent>
                        </Card>
                    </div>
                </TabsContent>

                <TabsContent value="mutation" className="pt-4">
                    <Notice tone="info" title="A plan, not a run">
                        Changed files are ranked by risk. Pasting source or a diff in Test drafts adds line-level mutation hints here.
                    </Notice>
                    <section className="mt-4 grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">High-value mutation targets</h2>
                        {!mutations.length ? (
                            <EmptyState icon={<DnaIcon />} title="No source file to mutate">Choose a job with changed code, or paste a function in Test drafts.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Target</TableHead><TableHead>Line</TableHead><TableHead>Suggested mutations</TableHead><TableHead>Why</TableHead><TableHead>Confidence</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {mutations.map((target, index) => (
                                            <TableRow key={`${target.file}:${target.line ?? 'file'}:${index}`}>
                                                <TableCell className="max-w-[32rem] break-words font-mono text-xs">
                                                    {target.file}
                                                    {target.snippet ? <span className="mt-1 block rounded bg-muted px-1.5 py-1 font-mono text-[11px]">{target.snippet}</span> : null}
                                                </TableCell>
                                                <TableCell className="tabular-nums">{target.line ?? '—'}</TableCell>
                                                <TableCell className="text-xs">{target.operators.join(', ')}</TableCell>
                                                <TableCell className="text-xs text-muted-foreground">{target.reason}</TableCell>
                                                <TableCell><StatusBadge tone={target.confidence === 'high' ? 'ok' : target.confidence === 'medium' ? 'warn' : 'plain'}>{target.confidence}</StatusBadge></TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </section>
                </TabsContent>

                <TabsContent value="flaky" className="pt-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Stat label="Test runs recorded" value={flaky.runs.length} />
                        <Stat label="Runs with failures" value={flaky.failingRuns} tone={flaky.failingRuns ? 'warn' : 'ok'} />
                        <Stat label="Indexed tests" value={flaky.entries.length} tone={flaky.entries.some((entry) => entry.verdict === 'flaky') ? 'err' : 'plain'} />
                    </div>
                    {!flaky.available ? (
                        <Notice tone="warn" title="Flaky index unavailable" className="mt-4">{flaky.reason}</Notice>
                    ) : (
                        <section className="mt-4 grid gap-3">
                            <h2 className="text-lg font-semibold tracking-tight">Tests that failed</h2>
                            <p className="text-sm text-muted-foreground">Flaky = the same named test both failed and passed across runs. Repeated failure = it failed every time; that is a broken test or product, not a flake.</p>
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Test</TableHead><TableHead>Fails</TableHead><TableHead>Passes</TableHead><TableHead>Runs</TableHead><TableHead>Verdict</TableHead><TableHead>Confidence</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {flaky.entries.map((entry) => (
                                            <TableRow key={entry.name}>
                                                <TableCell className="max-w-[34rem] break-words font-mono text-xs">{entry.name}</TableCell>
                                                <TableCell className="tabular-nums">{entry.fails}</TableCell>
                                                <TableCell className="tabular-nums">{entry.passes}</TableCell>
                                                <TableCell className="tabular-nums">{entry.runs}</TableCell>
                                                <TableCell><StatusBadge tone={FLAKY_TONE[entry.verdict]}>{entry.verdict}</StatusBadge></TableCell>
                                                <TableCell><StatusBadge tone={entry.confidence === 'high' ? 'ok' : entry.confidence === 'medium' ? 'warn' : 'plain'}>{entry.confidence}</StatusBadge></TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                            {flaky.entries.some((entry) => entry.verdict === 'single-failure') ? <Notice tone="info">A single failure is not evidence of flakiness yet. Re-run the same test on the same commit.</Notice> : null}
                        </section>
                    )}
                    <section className="mt-6 grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">Test runs in these events</h2>
                        {!flaky.runs.length ? (
                            <EmptyState icon={<BugIcon />} title="No test command in the selected job">The job either did not run tests or used a command this console does not recognise.</EmptyState>
                        ) : (
                            <div className="overflow-x-auto rounded-md border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Command</TableHead><TableHead>Runner</TableHead><TableHead>Passed</TableHead><TableHead>Failed</TableHead><TableHead>When</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {flaky.runs.map((run) => (
                                            <TableRow key={run.id}>
                                                <TableCell className="max-w-[34rem] break-words font-mono text-xs">{run.command}</TableCell>
                                                <TableCell className="text-xs">{run.framework}</TableCell>
                                                <TableCell className="tabular-nums">{run.passed}</TableCell>
                                                <TableCell className={cn('tabular-nums', run.failed > 0 && 'text-destructive')}>{run.failed}</TableCell>
                                                <TableCell className="text-xs text-muted-foreground">{relativeTime(run.at)}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </section>
                </TabsContent>

                <TabsContent value="trend" className="pt-4">
                    <Notice tone="info" title="A trend of what the job recorded">
                        One column per test run, grouped by the test target in the command (or the runner when there is none). Bars are the pass share of the
                        counts the runner printed; a grey bar means the output had no counts. The newest 20 runs per suite are kept.
                    </Notice>
                    <div className="mt-4">
                        <ScoreTrend runs={flaky.runs} />
                    </div>
                </TabsContent>

                <TabsContent value="fleet" className="pt-4">
                    <QualityFleet repository={repository} ready={ready} />
                </TabsContent>

                <TabsContent value="proof" className="pt-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={proof.verdict === 'proven' ? 'ok' : proof.verdict === 'partial' ? 'warn' : 'err'}>{proof.verdict}</StatusBadge>
                        <span className="text-sm text-muted-foreground">Saved in this browser for {jobId ? 'this job' : 'the console'}.</span>
                        <Button type="button" variant="outline" size="sm" onClick={() => { setEvidence(EMPTY_PROOF); saveProof(jobId, EMPTY_PROOF); }}>Clear evidence</Button>
                    </div>
                    <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <Card>
                            <CardHeader>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div><CardTitle>Before the fix</CardTitle><CardDescription>The failing run, pasted or taken from this job.</CardDescription></div>
                                    <Button type="button" variant="outline" size="sm" disabled={!failingRun} onClick={() => failingRun && updateProof({ beforeCommand: failingRun.command, beforeOutput: failingRun.output })}>Use failing run</Button>
                                </div>
                            </CardHeader>
                            <CardContent className="grid gap-3">
                                <TextField label="Command" value={evidence.beforeCommand} placeholder="bun test src/checkout.test.ts" onChange={(value) => updateProof({ beforeCommand: value })} />
                                <Field label="Output"><Textarea rows={8} value={evidence.beforeOutput} aria-label="Output before the fix" className="font-mono text-xs" placeholder="exit code 1&#10;Tests: 1 failed" onChange={(event) => updateProof({ beforeOutput: event.target.value })} /></Field>
                            </CardContent>
                        </Card>
                        <Card>
                            <CardHeader>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div><CardTitle>After the fix</CardTitle><CardDescription>The same check passing, pasted or taken from this job.</CardDescription></div>
                                    <Button type="button" variant="outline" size="sm" disabled={!passingRun} onClick={() => passingRun && updateProof({ afterCommand: passingRun.command, afterOutput: passingRun.output })}>Use passing run</Button>
                                </div>
                            </CardHeader>
                            <CardContent className="grid gap-3">
                                <TextField label="Command" value={evidence.afterCommand} placeholder="bun test src/checkout.test.ts" onChange={(value) => updateProof({ afterCommand: value })} />
                                <Field label="Output"><Textarea rows={8} value={evidence.afterOutput} aria-label="Output after the fix" className="font-mono text-xs" placeholder="exit code 0&#10;Tests: 3 passed" onChange={(event) => updateProof({ afterOutput: event.target.value })} /></Field>
                            </CardContent>
                        </Card>
                    </div>
                    <section className="mt-6 grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">Checklist</h2>
                        <ul className="grid gap-2">
                            {proof.items.map((item) => (
                                <li key={item.id} className="flex items-start gap-3 rounded-md border p-3">
                                    <span className={cn('mt-0.5', item.done ? 'text-success' : 'text-muted-foreground')} aria-hidden="true">{item.done ? <CheckIcon className="size-4" /> : <XIcon className="size-4" />}</span>
                                    <div><p className="text-sm font-medium">{item.label}</p><p className="text-xs text-muted-foreground">{item.detail}</p></div>
                                </li>
                            ))}
                        </ul>
                    </section>
                </TabsContent>

                <TabsContent value="review" className="pt-4">
                    <Notice tone="info" title="A checklist, not an approval">
                        Use this before asking for review. The evidence-sensitive items come from the selected job, coverage report and attached proof.
                    </Notice>
                    <ul className="mt-4 grid gap-2">
                        {checks.map((check) => (
                            <li key={check.id} className={cn('flex items-start gap-3 rounded-md border p-3', check.tone === 'err' && 'border-destructive/40', check.tone === 'warn' && 'border-warning/40')}>
                                <Checkbox
                                    id={`review-${check.id}`}
                                    checked={Boolean(reviewed[check.id])}
                                    onCheckedChange={(value) => setReviewed((previous) => ({ ...previous, [check.id]: value === true }))}
                                    className="mt-0.5"
                                />
                                <div className="min-w-0">
                                    <label htmlFor={`review-${check.id}`} className="cursor-pointer text-sm font-medium">{check.title}</label>
                                    <p className="text-xs text-muted-foreground">{check.detail}</p>
                                </div>
                                {check.tone === 'err' ? <Badge variant="outline" className="ml-auto shrink-0 border-destructive/40 text-destructive">must</Badge> : check.tone === 'warn' ? <Badge variant="outline" className="ml-auto shrink-0 border-warning/40 text-warning">check</Badge> : null}
                            </li>
                        ))}
                    </ul>
                    <p className="mt-3 text-xs text-muted-foreground">Tick marks are only for this visit; they are not stored.</p>
                </TabsContent>
            </Tabs>

            <p className="flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheckIcon className="size-3.5" aria-hidden="true" />The console reads events the API already sanitized and text you paste. It never runs tests, uploads coverage, or writes to a repository.</p>
        </div>
    );
}
