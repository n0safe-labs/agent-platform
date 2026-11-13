import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ClipboardCheckIcon, SparklesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ROLE_LABEL, TERMINAL_STATES, relativeTime, stateMeta } from '@/lib/format';
import { ResultBar } from '@/components/app/test-results';
import { MODES, NO_FIELDS, TARGET_KINDS, buildReviewRequest, summariseTarget } from '@/lib/review-target';
import type { ReviewMode, TargetFields, TargetKind } from '@/lib/review-target';
import { cleanAsk } from '@/lib/assistant';
import { compareEnvironments } from '@/lib/environment-form';

export const Route = createFileRoute('/reviews')({
    head: () => ({ meta: [{ title: 'Reviews · Agent Platform' }] }),
    component: ReviewsPage,
});

type Outputs = InferContractRouterOutputs<AppContract>;
type Review = Outputs['reviews']['list']['reviews'][number];

function ReviewsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;
    const list = useQuery({
        ...orpc.reviews.list.queryOptions({ input: { limit: 40 } }),
        enabled: ready,
        // Poll only while something is still running.
        refetchInterval: (query) => (query.state.data?.reviews.some((review) => !TERMINAL_STATES.includes(review.state)) ? 10_000 : false),
    });
    const reviews = list.data?.reviews ?? [];

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Reviews"
                description="Describe what you want in your own words, or fill in the details: review a change, test an environment, or look into a problem."
            />
            <AskAssistant />
            <StartReview ready={ready} />
            <section className="grid gap-3">
                <h2 className="text-lg font-semibold tracking-tight">Recent reviews</h2>
                {!ready || list.isLoading ? <ListSkeleton rows={3} /> : list.isError ? (
                    <Notice tone="err" title="Could not load the reviews">{list.error.message}</Notice>
                ) : !reviews.length ? (
                    <EmptyState icon={<ClipboardCheckIcon />} title="No reviews yet">Start one above. Its result, and the test results when an environment was tried, show up here.</EmptyState>
                ) : (
                    <div className="grid gap-3 lg:grid-cols-2">{reviews.map((review) => <ReviewCard key={review.id} review={review} />)}</div>
                )}
            </section>
        </div>
    );
}

function AskAssistant() {
    const navigate = useNavigate();
    const [text, setText] = useState('');
    const ask = () => {
        const value = cleanAsk(text);
        if (value) void navigate({ to: '/chat', search: { ask: value } });
    };
    return (
        <Card className="border-primary/30 bg-primary/5">
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><SparklesIcon className="size-5 text-primary" />Describe what you want</CardTitle>
                <CardDescription>Say it the way you would to a colleague. The assistant works out what to look at, asks if something is unclear, and starts the work.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <Textarea
                    rows={3}
                    maxLength={8000}
                    value={text}
                    aria-label="Describe what you want"
                    placeholder="Review pull request 103 of owner/repo. Test the checkout on staging with real API calls. Look into why the nightly job failed."
                    className="bg-background"
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            ask();
                        }
                    }}
                />
                <div className="flex flex-wrap items-center gap-3">
                    <Button disabled={!cleanAsk(text)} onClick={ask}><SparklesIcon />Ask the assistant</Button>
                    <span className="text-xs text-muted-foreground">Ctrl+Enter to send. Prefer a form? Use the details below.</span>
                </div>
            </CardContent>
        </Card>
    );
}

function StartReview({ ready }: { ready: boolean }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: ready });
    const overview = useQuery({ ...orpc.environments.overview.queryOptions({ input: {} }), enabled: ready });
    const [mode, setMode] = useState<ReviewMode>('review');
    const [placeKey, setPlaceKey] = useState('');
    const [repository, setRepository] = useState('');
    const [kind, setKind] = useState<TargetKind>('pull_request');
    const [fields, setFields] = useState<TargetFields>(NO_FIELDS);
    const [instruction, setInstruction] = useState('');
    const [environment, setEnvironment] = useState('');
    const [focus, setFocus] = useState('');
    const [reportTo, setReportTo] = useState('');
    const [problem, setProblem] = useState('');

    const places = scopes.data?.scopes ?? [];
    const severalPlatforms = new Set(places.map((place) => place.platform)).size > 1;
    const key = (place: { platform: string; id: string }) => `${place.platform}\u0000${place.id}`;
    const place = places.find((entry) => key(entry) === placeKey);
    const environments = (overview.data?.environments ?? []).filter((entry) => entry.status !== 'retired').sort(compareEnvironments);
    const chosenEnvironment = environments.find((entry) => entry.name === environment);
    const set = (patch: Partial<TargetFields>) => { setFields({ ...fields, ...patch }); setProblem(''); };
    const modeInfo = MODES.find((entry) => entry.value === mode);

    const create = useMutation(
        orpc.reviews.create.mutationOptions({
            onSuccess: ({ jobId }) => {
                void invalidateRouters(queryClient, 'reviews', 'agentJobs');
                toast.success('The agent is on it');
                void navigate({ to: '/jobs/$jobId', params: { jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const submit = () => {
        const built = buildReviewRequest({ mode, kind, fields, place: place ? { platform: place.platform, id: place.id } : undefined, repository, instruction, environment, focus, reportTo });
        if ('error' in built) return setProblem(built.error);
        create.mutate(built.request);
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle>Or fill in the details</CardTitle>
                <CardDescription>{modeInfo?.hint} The agent never changes the code.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
                <Field label="What should the agent do?">
                    <ToggleGroup type="single" variant="outline" value={mode} className="flex-wrap" onValueChange={(value) => { if (value) { setMode(value as ReviewMode); setProblem(''); } }}>
                        {MODES.map((entry) => <ToggleGroupItem key={entry.value} value={entry.value}>{entry.label}</ToggleGroupItem>)}
                    </ToggleGroup>
                </Field>

                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                        label="Project"
                        value={placeKey}
                        placeholder={scopes.isLoading ? 'Loading…' : 'Choose a project'}
                        clearLabel="None, I will type a repository"
                        options={places.map((entry) => ({ value: key(entry), label: severalPlatforms ? `${entry.platformName} · ${entry.label}` : entry.label }))}
                        onChange={(value) => { setPlaceKey(value); setProblem(''); }}
                    />
                    {!place ? (
                        <TextField label="Or a repository" hint="owner/name, for example acme/shop. Use platform:owner/name when several platforms are connected." placeholder="owner/name" value={repository} onChange={(value) => { setRepository(value); setProblem(''); }} />
                    ) : (
                        <p className="self-end pb-2 text-xs text-muted-foreground">The code repository comes from the project’s binding.</p>
                    )}
                </div>
                {scopes.isSuccess && !places.length ? <Notice tone="info" title="No project yet">You can still type a repository. To pick projects, connect a platform first. <Link to="/bot" className="underline underline-offset-4">Set up a platform →</Link></Notice> : null}

                <Field label="What is it about?">
                    <ToggleGroup type="single" variant="outline" value={kind} className="flex-wrap" onValueChange={(value) => { if (value) { setKind(value as TargetKind); setProblem(''); } }}>
                        {TARGET_KINDS.map((target) => <ToggleGroupItem key={target.value} value={target.value}>{target.label}</ToggleGroupItem>)}
                    </ToggleGroup>
                </Field>

                {kind === 'url' ? (
                    <TextField label="Link" hint="Any pull request, issue, commit, release or compare link from a platform you connected." placeholder="https://github.com/owner/repo/pull/103" value={fields.url} onChange={(url) => set({ url })} />
                ) : null}
                {kind === 'ticket' || kind === 'pull_request' ? (
                    <TextField label={kind === 'ticket' ? 'Ticket number' : 'Pull request number'} inputMode="numeric" placeholder="123" value={fields.number} onChange={(number) => set({ number })} />
                ) : null}
                {kind === 'release' ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <TextField label="Release tag" placeholder="v1.4.0" value={fields.tag} onChange={(tag) => set({ tag })} />
                        <TextField label="Previous tag (optional)" hint="Left empty, the agent finds the release before it." placeholder="v1.3.2" value={fields.previousTag} onChange={(previousTag) => set({ previousTag })} />
                    </div>
                ) : null}
                {kind === 'range' ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <TextField label="Base" hint="Branch, tag or commit to compare from." placeholder="main" value={fields.base} onChange={(base) => set({ base })} />
                        <TextField label="Head" hint="Branch, tag or commit to compare to." placeholder="feature/login" value={fields.head} onChange={(head) => set({ head })} />
                    </div>
                ) : null}
                {kind === 'commits' ? (
                    <Field label="Commits" hint="Commit ids separated by spaces, commas or new lines.">
                        <Textarea rows={3} value={fields.commits} placeholder="a1b2c3d e4f5a6b" onChange={(event) => set({ commits: event.target.value })} />
                    </Field>
                ) : null}
                {kind === 'repository' ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <TextField label="Branch, tag or commit (optional)" hint="Left empty, the default branch." placeholder="main" value={fields.ref} onChange={(ref) => set({ ref })} />
                        <Field label="Only these paths (optional)" hint="One per line. Left empty, the whole repository.">
                            <Textarea rows={3} value={fields.paths} placeholder={'src/checkout\npackages/api'} onChange={(event) => set({ paths: event.target.value })} />
                        </Field>
                    </div>
                ) : null}
                {kind === 'diff' ? (
                    <>
                        <TextField label="Title (optional)" maxLength={200} value={fields.title} onChange={(title) => set({ title })} />
                        <Field label="Patch" hint="A unified diff from an email, a gist or CI.">
                            <Textarea rows={8} className="font-mono text-xs" value={fields.patch} placeholder="diff --git a/src/app.ts b/src/app.ts" onChange={(event) => set({ patch: event.target.value })} />
                        </Field>
                    </>
                ) : null}
                {kind === 'text' ? (
                    <>
                        <TextField label="Title" maxLength={200} placeholder="ADR 12: queue the exports" value={fields.title} onChange={(title) => set({ title })} />
                        <Field label="Document" hint="A design, a decision record, a runbook or a proposal.">
                            <Textarea rows={8} value={fields.body} onChange={(event) => set({ body: event.target.value })} />
                        </Field>
                    </>
                ) : null}
                {kind === 'task' ? <p className="text-sm text-muted-foreground">No target: what you write below is the whole task.</p> : null}

                <Field label="In your own words" hint={kind === 'task' ? 'Required: describe the task.' : 'Optional. Anything the agent should know or do that the fields above do not say.'}>
                    <Textarea rows={3} maxLength={4000} value={instruction} placeholder="Check that the new retry logic cannot send the email twice." onChange={(event) => { setInstruction(event.target.value); setProblem(''); }} />
                </Field>

                {mode === 'test' ? (
                    <SelectField
                        label="Environment"
                        value={environment}
                        clearLabel="Let the agent choose"
                        options={environments.map((entry) => ({ value: entry.name, label: `${entry.name} · ${entry.kind}${entry.protected ? ' (protected, read-only)' : ''}${entry.status === 'proposed' ? ' · not confirmed' : ''}` }))}
                        hint={chosenEnvironment?.protected ? 'This environment is protected: it is only read, never written to.' : undefined}
                        onChange={setEnvironment}
                    />
                ) : null}

                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Focus (optional)" hint="What to look at first.">
                        <Textarea rows={2} maxLength={1500} value={focus} onChange={(event) => setFocus(event.target.value)} />
                    </Field>
                    <TextField label="Post the result on ticket or pull request number (optional)" inputMode="numeric" value={reportTo} onChange={(value) => { setReportTo(value); setProblem(''); }} />
                </div>

                {problem ? <Notice tone="err">{problem}</Notice> : null}
                <div>
                    <LoadingButton loading={create.isPending} disabled={!canWrite} title={canWrite ? undefined : 'Read-only access'} onClick={submit}>
                        {mode === 'test' ? 'Start the test' : mode === 'investigate' ? 'Start the investigation' : 'Start the review'}
                    </LoadingButton>
                </div>
            </CardContent>
        </Card>
    );
}

function ReviewCard({ review }: { review: Review }) {
    const meta = stateMeta({ state: review.state });
    const run = review.testRun;
    return (
        <Card className="transition-colors hover:bg-muted/30">
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                    <Link to="/jobs/$jobId" params={{ jobId: review.id }} className="min-w-0 break-words hover:underline">{review.title}</Link>
                </CardTitle>
                <CardDescription className="break-words">{summariseTarget(review.target, review.targetType)} · {review.repository}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{ROLE_LABEL[review.role] ?? review.role}</Badge>
                    <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                    {review.environment ? <Badge variant="outline">Tested on {review.environment}</Badge> : null}
                </div>
                {review.resultSummary ? <p className="line-clamp-4 whitespace-pre-wrap break-words text-muted-foreground">{review.resultSummary}</p> : null}
                {run ? <ResultBar passed={run.passed} failed={run.failed} skipped={run.skipped} /> : null}
                <p className="text-xs text-muted-foreground">
                    {review.requestedBy ? `Asked by ${review.requestedBy} · ` : ''}
                    <span title={review.createdAt}>{relativeTime(review.createdAt)}</span>
                </p>
            </CardContent>
        </Card>
    );
}
