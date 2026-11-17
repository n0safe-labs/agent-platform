import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { GitBranchIcon, GitMergeIcon, TagIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, ListSkeleton, Notice, PageHeader } from '@/components/app/kit';
import { DataSourceBadge, runsSource, type DataSource } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime, stateMeta } from '@/lib/format';
import {
    adviseSemver,
    buildChangelog,
    clusterIncidents,
    groupReleaseTrains,
    readReleaseDrafts,
    writeReleaseDrafts,
    updateDraft,
    STAGE_LABEL,
    type Changelog,
    type ReleaseCommit,
    type ReleaseDraft,
    type ReleaseJob,
    type ReleaseTrain,
    type StageGate,
} from '@/lib/releases';
import { DependencySection, IncidentSection, PromotionSection } from './operations';
import { PlansSection } from './plans';
import { CopyTextButton, DownloadTextButton, filePart, GateBadge, ReleaseSection } from './shared';
import { BOARD_COLUMNS, BOARD_META, buildBoard, countByColumn, jobDuration, trainColumn } from '@/components/delivery/board-model';
import type { BoardColumn } from '@/components/delivery/board-model';

const COLUMN_TEXT: Record<BoardColumn, string> = {
    gate: 'text-warning',
    failing: 'text-destructive',
    ready: 'text-success',
    released: 'text-info',
};

const COLUMN_BADGE: Record<BoardColumn, string> = {
    gate: 'border-warning/40 text-warning',
    failing: 'border-destructive/40 text-destructive',
    ready: 'border-success/40 text-success',
    released: 'border-info/40 text-info',
};

export function ReleaseCenterPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;

    const recent = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100, sortBy: 'updatedAt' } }),
        enabled: ready,
        refetchInterval: 60_000,
    });
    const jobs = (recent.data?.jobs ?? []) as ReleaseJob[];
    const trains = useMemo(() => groupReleaseTrains(jobs), [jobs]);
    const incidents = useMemo(() => clusterIncidents(jobs), [jobs]);

    const search = useSearch({ from: '/releases-center' });
    const navigate = useNavigate();
    const pickedKey = search.train ?? null;
    const selected = trains.find((train) => train.key === pickedKey) ?? trains[0] ?? null;
    const setPickedKey = (key: string) => void navigate({ to: '/releases-center', search: { train: key }, replace: true });

    // The same four columns as the delivery board, counted over release trains only.
    const counts = countByColumn(buildBoard({ trains, jobs }));
    const columnSource: Record<(typeof BOARD_COLUMNS)[number], DataSource> = {
        gate: 'unreported',
        failing: 'measured',
        ready: 'estimated',
        released: runsSource(counts.released),
    };

    const [drafts, setDrafts] = useState<Record<string, ReleaseDraft>>({});
    const [draftsLoaded, setDraftsLoaded] = useState(false);
    useEffect(() => {
        try {
            setDrafts(readReleaseDrafts(window.localStorage));
        } catch {
            setDrafts({});
        }
        setDraftsLoaded(true);
    }, []);
    useEffect(() => {
        if (!draftsLoaded) return;
        try {
            writeReleaseDrafts(window.localStorage, drafts);
        } catch {
            // Storage blocked: the notes stay in memory for this page view.
        }
    }, [drafts, draftsLoaded]);

    const commitsQuery = useQuery({
        ...orpc.insights.commits.queryOptions({ input: { repository: selected?.repository ?? 'none/none', limit: 50 } }),
        enabled: ready && Boolean(selected?.repository),
    });
    const commits = useMemo<ReleaseCommit[]>(
        () =>
            selected
                ? (commitsQuery.data?.items ?? []).map((commit) => ({
                      sha: commit.sha,
                      message: commit.message,
                      author: commit.author,
                      date: commit.date,
                      url: commit.url,
                      repository: selected.repository,
                  }))
                : [],
        [commitsQuery.data, selected],
    );

    const draft = selected ? drafts[selected.key] : undefined;
    const currentVersion = draft?.version || selected?.version || '';
    const changelog = useMemo<Changelog>(
        () =>
            buildChangelog({
                version: currentVersion || null,
                repository: selected?.repository ?? '',
                jobs: selected?.jobs ?? [],
                commits,
                generatedAt: selected?.latestFinishedAt ?? selected?.latestAt,
            }),
        [currentVersion, selected, commits],
    );
    const changes = changelog.entries.map((entry) => ({ kind: entry.kind, breaking: entry.breaking }));
    const advice = currentVersion ? adviseSemver({ current: currentVersion, changes }) : null;
    const releaseLabel = currentVersion ? `v${currentVersion.replace(/^v/i, '')}` : selected?.label ?? 'Unreleased';

    const setVersion = (version: string) => {
        if (!selected) return;
        setDrafts((current) => updateDraft(current, selected.key, { version }));
    };
    const saveNotes = (notes: string) => {
        if (!selected) return;
        setDrafts((current) => updateDraft(current, selected.key, { notes }));
    };

    return (
        <div className="grid gap-8">
            <PageHeader
                title="Release center"
                description="Recent work grouped into release trains, with gate evidence, changelog drafts, canary plans, incidents, promotion evidence and runbooks. Everything here is a local draft: this page never deploys or promotes anything."
                actions={
                    <Button variant="outline" asChild>
                        <Link to="/delivery">Delivery board</Link>
                    </Button>
                }
            />

            <Notice tone="info" title="What this page can and cannot know">
                <ul className="list-disc space-y-0.5 pl-5">
                    <li>Release labels come from job branches, titles or base refs; a repository with no version label is shown as “Unversioned”, never given an invented version.</li>
                    <li>Stages are evidence from agent jobs, not a CI system. A gate with no job evidence says “No evidence” rather than “passed”.</li>
                    <li>Drafts, notes and checklist ticks stay in this browser. Commit lists come from the code host and may include work outside the train.</li>
                </ul>
            </Notice>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {BOARD_COLUMNS.map((id) => (
                    <div key={id} className="rounded-lg border bg-card p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{BOARD_META[id].label}</p>
                            <DataSourceBadge
                                source={columnSource[id]}
                                detail={id === 'ready' ? 'A forecast from agent-job evidence, not a CI verdict.' : id === 'gate' ? 'No evidence was found; this is not a failure and not zero.' : undefined}
                            />
                        </div>
                        <p className="mt-1 text-2xl font-semibold tabular-nums">{counts[id]}</p>
                    </div>
                ))}
            </div>
            <p className="text-xs text-muted-foreground">
                The same four columns as the delivery board, counted over release trains only. “Waiting on a gate” means no evidence was found; it is not a failure, and a forecast is not a recorded release.
            </p>

            <ReleaseSection
                id="release-trains"
                title="Release trains"
                description="Recent jobs grouped by repository and version label. A failed job in the same group stays in the train so the gate it broke is visible."
                action={selected ? <Badge variant="outline">{selected.label}</Badge> : null}
            >
                {!ready || recent.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : recent.isError ? (
                    <Notice tone="err" title="Could not load recent jobs">{recent.error.message}</Notice>
                ) : !trains.length ? (
                    <EmptyState icon={<GitMergeIcon />} title="No release train yet">
                        A train appears when recent jobs have succeeded. Give a job a branch such as <code>release/1.4.0</code> or put a semantic version in its title to group it.
                    </EmptyState>
                ) : (
                    <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
                        <TrainList trains={trains} selected={selected} onPick={setPickedKey} />
                        {selected ? <TrainDetail train={selected} draft={draft} onVersion={setVersion} onNotes={saveNotes} /> : null}
                    </div>
                )}
            </ReleaseSection>

            <ReleaseSection
                id="release-changelog"
                title="Changelog and semver"
                description="Generated from succeeded job summaries and recent repository commits. The advisor only recommends a number; it does not tag or release."
                action={
                    selected ? (
                        <div className="flex flex-wrap gap-2">
                            <CopyTextButton text={changelog.markdown} label="Copy changelog" />
                            <DownloadTextButton filename={`${filePart(selected.repository)}-${filePart(releaseLabel)}-changelog.md`} text={changelog.markdown} label="Download" />
                        </div>
                    ) : null
                }
            >
                {!selected ? (
                    <EmptyState icon={<TagIcon />} title="No train selected">Choose or create a release train before generating a changelog.</EmptyState>
                ) : (
                    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">{releaseLabel}</CardTitle>
                                <CardDescription>
                                    {changelog.entries.length} change{changelog.entries.length === 1 ? '' : 's'} · {changelog.jobCount} succeeded job{changelog.jobCount === 1 ? '' : 's'} · {changelog.commitCount} recent commit{changelog.commitCount === 1 ? '' : 's'}
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-3">
                                {commitsQuery.isLoading ? <p className="text-sm text-muted-foreground">Loading recent commits…</p> : null}
                                {commitsQuery.isError ? <Notice tone="warn" title="Commits unavailable">The changelog uses job summaries only. {commitsQuery.error.message}</Notice> : null}
                                {commitsQuery.data?.error ? <Notice tone="warn" title="The code host returned an error">The changelog uses job summaries only. {commitsQuery.data.error}</Notice> : null}
                                <div className="flex flex-wrap gap-1.5">
                                    {changelog.sections.map((section) => <Badge key={section.kind} variant="secondary">{section.label} {section.entries.length}</Badge>)}
                                    {changelog.breaking.length ? <Badge variant="destructive">Breaking {changelog.breaking.length}</Badge> : null}
                                </div>
                                <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-sans text-xs leading-relaxed">{changelog.markdown}</pre>
                                <p className="text-xs text-muted-foreground">Recent commits are the repository’s newest commits, not a range computed from this version. Review before publishing.</p>
                            </CardContent>
                        </Card>
                        <SemverCard current={currentVersion} advice={advice} onUse={(version) => setVersion(version)} />
                    </div>
                )}
            </ReleaseSection>

            <PlansSection train={selected} changelog={changelog} incidents={incidents} />
            <IncidentSection incidents={incidents} />
            <PromotionSection train={selected} />
            <DependencySection repository={selected?.repository ?? null} commits={commits} loading={commitsQuery.isLoading} error={commitsQuery.isError ? commitsQuery.error.message : commitsQuery.data?.error ?? null} />
        </div>
    );
}

function TrainList({ trains, selected, onPick }: { trains: ReleaseTrain[]; selected: ReleaseTrain | null; onPick: (key: string) => void }) {
    return (
        <ul className="grid list-none content-start gap-1.5 p-0" aria-label="Release trains">
            {trains.map((train) => {
                const active = train.key === selected?.key;
                const column = trainColumn(train);
                const meta = BOARD_META[column];
                return (
                    <li key={train.key}>
                        <button
                            type="button"
                            onClick={() => onPick(train.key)}
                            aria-current={active ? 'true' : undefined}
                            className={`grid w-full gap-1 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'}`}
                        >
                            <span className="flex flex-wrap items-center gap-2">
                                <span className="min-w-0 flex-1 truncate font-medium">{train.repository}</span>
                                <Badge variant="outline">{train.label}</Badge>
                            </span>
                            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span className={COLUMN_TEXT[column]}>{meta.label}</span>
                                <span>{train.readiness.succeeded} succeeded</span>
                                <span>{relativeTime(train.latestAt)}</span>
                            </span>
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

function TrainDetail({ train, draft, onVersion, onNotes }: { train: ReleaseTrain; draft: ReleaseDraft | undefined; onVersion: (value: string) => void; onNotes: (value: string) => void }) {
    const column = trainColumn(train);
    const label = BOARD_META[column].label;
    const missing = train.readiness.missing.map((stage) => STAGE_LABEL[stage]).join(', ');
    const blockers = train.readiness.blockers.map((stage) => STAGE_LABEL[stage]).join(', ');
    return (
        <div className="grid min-w-0 gap-4">
            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                        <GitBranchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                        <span className="break-all">{train.repository}</span>
                        <Badge variant="outline">{train.label}</Badge>
                        <Badge variant="outline" className={COLUMN_BADGE[column]}>
                            {column === 'failing' && blockers ? `Failing checks: ${blockers}` : column === 'gate' && missing ? `Waiting on a gate: ${missing}` : label}
                        </Badge>
                        <DataSourceBadge source={column === 'gate' ? 'unreported' : 'estimated'} detail="Gates are evidence from agent jobs, not a CI system's verdict." />
                    </CardTitle>
                    <CardDescription>
                        Latest activity {relativeTime(train.latestAt)} · {train.readiness.succeeded} succeeded · {train.readiness.running} running · {train.readiness.failed} failed.
                        {train.versionSource ? ` Version read from the ${train.versionSource}.` : ' No version label was found on these jobs.'}
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                        {train.stages.map((stage) => <StageCard key={stage.stage} stage={stage} />)}
                    </div>
                    <p className="text-xs text-muted-foreground">A gate is evidence from jobs, not a CI result: “Passed” means a job in that stage succeeded. “No evidence” means none was found in the loaded window.</p>
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Local draft</CardTitle>
                    <CardDescription>Stored only in this browser under the release train’s key. It is not sent to the API and does not change a tag or release.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <Field label="Version for notes and advice" hint="Leave blank to use the version found on the jobs.">
                        <Input value={draft?.version ?? ''} placeholder={train.version ?? '1.4.0'} onChange={(event) => onVersion(event.target.value)} />
                    </Field>
                    <Field label="Release notes draft" hint="Kept with this train in localStorage. The changelog below is regenerated from jobs and commits.">
                        <Textarea value={draft?.notes ?? ''} rows={4} placeholder="What should readers know before this release?" onChange={(event) => onNotes(event.target.value)} />
                    </Field>
                    <p className="text-xs text-muted-foreground">{draft?.updatedAt ? `Saved in this browser ${relativeTime(draft.updatedAt)}.` : 'Nothing saved yet.'}</p>
                </CardContent>
            </Card>
        </div>
    );
}

function StageCard({ stage }: { stage: StageGate }) {
    const tone = stage.status === 'passed' ? 'text-success' : stage.status === 'failed' ? 'text-destructive' : stage.status === 'running' ? 'text-info' : 'text-muted-foreground';
    return (
        <div className="grid content-start gap-2 rounded-lg border p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-sm font-medium">{STAGE_LABEL[stage.stage]}</span>
                <GateBadge status={stage.status} />
            </div>
            <p className={`text-xs ${tone}`}>{stage.passed} passed · {stage.failed} failed · {stage.running} running</p>
            {stage.jobs.length ? (
                <ul className="grid gap-1 text-xs">
                    {stage.jobs.slice(0, 3).map((job) => (
                        <li key={job.id} className="min-w-0">
                            <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="block truncate underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={`${job.sourceRef}: ${job.issueTitle ?? 'No title'} (${stateMeta(job).label})`}>
                                {job.sourceRef}
                            </Link>
                            <span className="text-muted-foreground">{stateMeta(job).label} · {jobDuration(job.durationMs)}</span>
                        </li>
                    ))}
                    {stage.jobs.length > 3 ? <li className="text-muted-foreground">+{stage.jobs.length - 3} more in this train</li> : null}
                </ul>
            ) : (
                <p className="text-xs text-muted-foreground">{stage.stage === 'publish' ? 'No job recorded a published result.' : 'No job evidence in the loaded window.'}</p>
            )}
            {stage.stage === 'publish' && stage.status === 'pending' ? <p className="text-[11px] text-muted-foreground">Publishing stays manual.</p> : null}
        </div>
    );
}

function SemverCard({ current, advice, onUse }: { current: string; advice: ReturnType<typeof adviseSemver> | null; onUse: (version: string) => void }) {
    return (
        <Card>
            <CardHeader className="pb-2">
                <CardTitle className="text-base">Semver advisor</CardTitle>
                <CardDescription>Breaking changes and feature/fix kinds from the changelog. Under 0.x, a breaking change bumps the minor version.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="grid gap-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Current</p>
                    <p className="font-mono text-sm">{current || '—'}</p>
                </div>
                {!current ? (
                    <p className="text-sm text-muted-foreground">Add a version to the local draft or pick a versioned train to get an advice.</p>
                ) : advice && !advice.valid ? (
                    <Notice tone="warn" title="Not a semantic version">{advice.error}</Notice>
                ) : advice ? (
                    <>
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary" className="capitalize">{advice.bump}</Badge>
                            <span className="font-mono text-lg font-semibold">{advice.recommended}</span>
                        </div>
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                            {advice.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                        </ul>
                        {advice.recommended !== current ? <Button type="button" size="sm" variant="outline" onClick={() => onUse(advice.recommended)}>Use {advice.recommended} in the draft</Button> : null}
                    </>
                ) : null}
                <p className="text-xs text-muted-foreground">Advice only. Tagging, releasing and publishing are outside this page.</p>
            </CardContent>
        </Card>
    );
}
