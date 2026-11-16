import { useMemo, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckCircle2Icon, ChevronRightIcon, CircleXIcon, ExternalLinkIcon, FileTextIcon, GitCommitHorizontalIcon, GitPullRequestIcon, ListChecksIcon, MessageSquareIcon, MessageSquareTextIcon, ScrollTextIcon, SettingsIcon, TerminalIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { EmptyState, StatusBadge } from '@/components/app/kit';
import { Mermaid, RichText } from '@/components/rich-text';
import { RetryDialog } from '@/components/session/retry-dialog';
import { OutcomeActions } from '@/components/job/outcome-actions';
import { ArtifactDiff } from '@/components/job/artifact-diff';
import { ArtifactPanel } from '@/components/job/artifact-panel';
import { BestOfNPanel } from '@/components/job/best-of-n-panel';
import { duration, FAILURE_LABEL, STATE_META } from '@/lib/format';
import { failureAction, validationProblems, type FailureAction } from '@/lib/job-view';
import { finalText, sessionActivity, type Session } from '@/lib/session';

type OutcomeJob = {
    id: string;
    state: string;
    agentProvider: string | null;
    agentModel: string | null;
    resultSummary: string | null;
    failureMessage: string | null;
    failureKind?: string | null;
    durationMs: number | null;
    startedAt: string | null;
    role?: string | null;
    pullRequestUrl?: string | null;
    branchName?: string | null;
    codePlugin?: string;
    repositoryFullName?: string;
    issueTitle?: string | null;
    validation?: Record<string, unknown> | null;
};

export type ExtraPublication = { codePlugin: string; repository: string; pullRequestUrl?: string; branchName?: string; changedFiles?: number; skippedReason?: string; error?: string };

/** `validation` is loose JSON: keep only well-formed entries. */
export function extraPublications(validation: Record<string, unknown> | null | undefined): ExtraPublication[] {
    const list = validation?.extraPublications;
    if (!Array.isArray(list)) return [];
    const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
    return list.flatMap((entry) => {
        const item = entry as Record<string, unknown> | null;
        const codePlugin = text(item?.codePlugin);
        const repository = text(item?.repository);
        if (!item || !codePlugin || !repository) return [];
        return [{ codePlugin, repository, pullRequestUrl: text(item.pullRequestUrl), branchName: text(item.branchName), changedFiles: typeof item.changedFiles === 'number' ? item.changedFiles : undefined, skippedReason: text(item.skippedReason), error: text(item.error) }];
    });
}

const CHECK_ACTION = /\b(test|tests|vitest|jest|pytest|lint|typecheck|build|check|tsc|ruff|eslint)\b/i;
const CHECK_RUNNER = /^(?:bun|npm|pnpm|yarn|npx|node|deno|vitest|jest|pytest|python3?|go|cargo|make|tsc|eslint|ruff)\b/;
const NOISE = /^(?:cat|find|ls|grep|rg|echo|sed|awk|head|tail|git|cd|stat|file|wc)\b/;

/** A check is a command that RUNS tests/lint/build — not one that mentions a test file while reading. */
const isCheckCommand = (command: string): boolean =>
    command
        .split(/&&|;/)
        .map((segment) => segment.trim().replace(/^cd\s+\S+\s+/, ''))
        .some((segment) => !NOISE.test(segment) && CHECK_RUNNER.test(segment) && CHECK_ACTION.test(segment));


const FAILED_STATES = ['FAILED', 'TIMED_OUT', 'CANCELLED'];

function Section({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground [&_svg]:size-3.5">{icon}{title}</h3>
            {children}
        </section>
    );
}

/** The suggested next step for a failure, as buttons: retry (with a note), tell the agent, open the policy. */
function NextStep({ action, jobId, note, onTell }: { action: FailureAction; jobId: string; note: string; onTell?: (() => void) | undefined }) {
    const button = (kind: 'retry' | 'retry-note' | 'tell' | 'settings', primary: boolean) => {
        const variant = primary ? 'default' : 'outline';
        if (kind === 'retry') return <RetryDialog key={kind} jobId={jobId} size="sm" variant={variant}>Retry</RetryDialog>;
        if (kind === 'retry-note') return <RetryDialog key={kind} jobId={jobId} size="sm" variant={variant} defaultNote={note}>Retry with a note</RetryDialog>;
        if (kind === 'tell') return onTell ? <Button key={kind} size="sm" variant={variant} onClick={onTell}><MessageSquareTextIcon />Tell the agent</Button> : null;
        return <Button key={kind} asChild size="sm" variant={variant}><Link to="/repositories"><SettingsIcon />Open settings</Link></Button>;
    };
    return (
        <div className="grid gap-2">
            <p className="text-xs text-muted-foreground">{action.hint}</p>
            <div className="flex flex-wrap gap-2">
                {button(action.primary, true)}
                {action.secondary ? button(action.secondary, false) : null}
            </div>
        </div>
    );
}

function PublishRow({ icon, title, meta, status, url, urlLabel = 'Open' }: { icon: ReactNode; title: string; meta?: ReactNode; status?: ReactNode; url?: string | undefined; urlLabel?: string }) {
    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
            <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
            <span className="min-w-0 break-all font-medium">{title}</span>
            {status}
            {meta ? <span className="min-w-0 break-words text-xs text-muted-foreground">{meta}</span> : null}
            {url ? <Button asChild variant="outline" size="xs" className="ml-auto"><a href={url} target="_blank" rel="noreferrer">{urlLabel} <ExternalLinkIcon /></a></Button> : null}
        </li>
    );
}

/**
 * The end state in the shape of a good review: the result in prose, what was published, what went wrong and what to do about it,
 * what the agent touched and how it checked. The full transcript is the main column.
 */
export function JobOutcome({ job, session, live, onOpenSession, onTell }: { job: OutcomeJob; session: Session; live: boolean; onOpenSession?: (() => void) | undefined; onTell?: (() => void) | undefined }) {
    const activity = useMemo(() => sessionActivity(session), [session]);
    const final = (job.resultSummary ?? '').trim() || finalText(session);
    const meta = STATE_META[job.state] ?? { label: job.state, tone: 'plain' as const };
    const took = job.durationMs !== null ? duration(job.durationMs) : job.startedAt && live ? `${duration(Date.now() - new Date(job.startedAt).getTime())} so far` : null;
    const checks = activity.commands.filter((entry) => isCheckCommand(entry.command));
    const otherCommands = activity.commands.filter((entry) => !isCheckCommand(entry.command));
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
    const extras = extraPublications(job.validation);
    const problems = validationProblems(job.validation, session);
    const comments = session.items.filter((item) => item.kind === 'notice' && item.type === 'agent.comment_posted').length;
    const failed = FAILED_STATES.includes(job.state);
    const failureLabel = FAILURE_LABEL[job.failureKind ?? ''] ?? (job.state === 'CANCELLED' ? 'Cancelled' : 'The job did not finish');
    const commit = typeof job.validation?.commitSha === 'string' ? job.validation.commitSha : '';
    const changedFiles = typeof job.validation?.changedFiles === 'number' ? job.validation.changedFiles : undefined;
    const published = job.validation?.publication === 'published' || Boolean(job.pullRequestUrl);
    const reviewed = job.role === 'code_reviewer' && job.state === 'SUCCEEDED';
    const strugglingLive = live && session.toolErrors >= 3;
    // A run's shape, drawn from what actually happened: no invented steps, no AI call to explain it.
    const edited = activity.files.filter((file) => file.edits);
    const phases = [
        { id: 'explore', label: `Explored · ${activity.tools.filter((tool) => /read|search|list|glob|grep/i.test(tool.name)).reduce((sum, tool) => sum + tool.count, 0)} calls` },
        edited.length ? { id: 'change', label: `Changed · ${edited.length} file${edited.length === 1 ? '' : 's'}` } : null,
        activity.commands.length ? { id: 'run', label: `Ran · ${activity.commands.length} command${activity.commands.length === 1 ? '' : 's'}` } : null,
        checks.length ? { id: 'verify', label: `Verified · ${checks.length} check${checks.length === 1 ? '' : 's'}` } : null,
        job.pullRequestUrl ? { id: 'publish', label: 'Draft pull/merge request' } : null,
    ].filter((phase): phase is { id: string; label: string } => Boolean(phase && !phase.label.includes('· 0 ')));
    const flow = phases.length > 1 ? `flowchart LR\n  start["Task"]\n${phases.map((phase, index) => `  ${index === 0 ? 'start' : phases[index - 1].id} --> ${phase.id}["${phase.label.replace(/"/g, '')}"]`).join('\n')}` : '';
    // A real command can be a 40-line heredoc; the list is for scanning, the title keeps the whole thing.
    const shortCommand = (command: string) => command.split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 150);
    const toolCalls = activity.tools.reduce((sum, tool) => sum + tool.count, 0);

    return (
        <div className="grid gap-5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
                <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                {took ? <span>{took}</span> : null}
                {provider ? <span>· {provider}</span> : null}
                {onOpenSession ? <Button size="xs" variant="ghost" className="ml-auto" onClick={onOpenSession}>Go to the session <ChevronRightIcon /></Button> : null}
            </div>

            {failed ? (
                <div className="grid gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3" role="alert">
                    <div className="flex items-start gap-2">
                        <CircleXIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                        <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{failureLabel}{job.failureKind ? <Badge variant="outline" className="font-mono text-[10px] font-normal">{job.failureKind}</Badge> : null}</p>
                            {job.failureMessage ? <p className="mt-0.5 break-words text-sm text-muted-foreground">{job.failureMessage}</p> : null}
                        </div>
                    </div>
                    {job.state === 'CANCELLED' && !job.failureKind ? <NextStep action={failureAction('cancelled')} jobId={job.id} note="" /> : <NextStep action={failureAction(job.failureKind)} jobId={job.id} note={`The last attempt failed (${failureLabel.toLowerCase()}${job.failureMessage ? `: ${job.failureMessage.slice(0, 300)}` : ''}). `} />}
                </div>
            ) : null}
            {strugglingLive ? (
                <div className="grid gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3">
                    <p className="flex items-center gap-2 text-sm font-medium"><TriangleAlertIcon className="size-4 text-warning" aria-hidden="true" />{session.toolErrors} calls failed so far</p>
                    <NextStep action={failureAction(null, true)} jobId={job.id} note="" onTell={onTell} />
                </div>
            ) : null}

            <Section title="Result" icon={<ScrollTextIcon />}>
                {final ? (
                    <RichText markdown={final} />
                ) : (
                    <EmptyState icon={<FileTextIcon />} title={live ? 'Waiting for the agent’s first answer' : 'The agent produced no final answer'}>
                        {live ? 'It will appear here as soon as the agent writes it.' : job.failureMessage ?? 'The run ended before the agent wrote a summary.'}
                    </EmptyState>
                )}
            </Section>

            <OutcomeActions job={job} live={live} session={session} />

            {!live ? <ArtifactDiff jobId={job.id} /> : null}
            <ArtifactPanel jobId={job.id} />
            <BestOfNPanel jobId={job.id} />

            {published || extras.length || comments || reviewed || (job.state === 'SUCCEEDED' && job.validation?.publication === 'skipped') ? (
                <Section title="Published" icon={<GitPullRequestIcon />}>
                    <ul className="grid gap-2">
                        {job.pullRequestUrl ? (
                            <PublishRow
                                icon={<GitPullRequestIcon />}
                                title={job.repositoryFullName ?? 'Main repository'}
                                status={<StatusBadge tone="ok">{job.state === 'SUCCEEDED' ? 'Draft ready for review' : 'Draft opened'}</StatusBadge>}
                                meta={[job.codePlugin, job.branchName, changedFiles !== undefined ? `${changedFiles} file${changedFiles === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}
                                url={job.pullRequestUrl}
                                urlLabel="Open pull request"
                            />
                        ) : null}
                        {commit ? <PublishRow icon={<GitCommitHorizontalIcon />} title={`Commit ${commit.slice(0, 7)}`} meta={job.branchName ?? undefined} /> : null}
                        {extras.map((extra) => (
                            <PublishRow
                                key={`${extra.codePlugin}:${extra.repository}`}
                                icon={<GitPullRequestIcon />}
                                title={extra.repository}
                                status={extra.error ? <StatusBadge tone="err">Failed</StatusBadge> : extra.pullRequestUrl ? <StatusBadge tone="ok">Opened</StatusBadge> : <StatusBadge>Skipped</StatusBadge>}
                                meta={[extra.codePlugin, extra.branchName, extra.changedFiles !== undefined ? `${extra.changedFiles} files` : '', extra.error ?? (extra.skippedReason ? `Skipped: ${extra.skippedReason}` : '')].filter(Boolean).join(' · ')}
                                url={extra.pullRequestUrl}
                            />
                        ))}
                        {reviewed ? <PublishRow icon={<MessageSquareIcon />} title="Review" status={<StatusBadge tone="ok">Posted</StatusBadge>} meta="The review is on the pull/merge request." /> : null}
                        {comments ? <PublishRow icon={<MessageSquareIcon />} title={`${comments} comment${comments === 1 ? '' : 's'} posted`} meta="By the agent, on the ticket or pull request." /> : null}
                        {!published && !extras.length && job.state === 'SUCCEEDED' && job.validation?.publication === 'skipped' ? (
                            <PublishRow icon={<GitPullRequestIcon />} title="Nothing was published" meta={typeof job.validation.publicationReason === 'string' ? job.validation.publicationReason : 'Nothing needed to be published.'} />
                        ) : null}
                    </ul>
                </Section>
            ) : null}

            {problems.length ? (
                <Section title="Problems" icon={<TriangleAlertIcon />}>
                    <div className="grid gap-2">
                        {problems.map((group) => (
                            <div key={group.title} className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2">
                                <p className="text-xs font-medium">{group.title}</p>
                                <ul className="mt-1 grid list-disc gap-0.5 pl-4 text-xs text-muted-foreground">{group.items.map((item) => <li key={item} className="break-words">{item}</li>)}</ul>
                            </div>
                        ))}
                    </div>
                </Section>
            ) : null}

            {activity.tools.length ? (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5"><TerminalIcon className="size-3.5" />{activity.commands.length} command{activity.commands.length === 1 ? '' : 's'}</span>
                    <span className="flex items-center gap-1.5"><FileTextIcon className="size-3.5" />{activity.files.length} file{activity.files.length === 1 ? '' : 's'} touched</span>
                    <span className="flex items-center gap-1.5"><ListChecksIcon className="size-3.5" />{toolCalls} tool call{toolCalls === 1 ? '' : 's'}</span>
                </div>
            ) : null}

            {checks.length ? (
                <Section title="Checks it ran" icon={<CheckCircle2Icon />}>
                    <ul className="grid gap-1 rounded-md border p-2">
                        {checks.slice(0, 12).map((check, index) => (
                            <li key={`${check.command}-${index}`} className="flex items-center gap-2">
                                {check.ok ? <CheckCircle2Icon className="size-3.5 shrink-0 text-success" aria-label="Passed" /> : <CircleXIcon className="size-3.5 shrink-0 text-destructive" aria-label="Failed" />}
                                <code className="min-w-0 truncate text-xs" title={check.command}>{shortCommand(check.command)}</code>
                            </li>
                        ))}
                    </ul>
                </Section>
            ) : null}

            {otherCommands.length ? (
                <Collapsible>
                    <CollapsibleTrigger asChild><Button variant="ghost" size="xs" className="text-muted-foreground">Other commands ({otherCommands.length})</Button></CollapsibleTrigger>
                    <CollapsibleContent>
                        <ul className="mt-2 grid gap-1 rounded-md border p-2">
                            {otherCommands.slice(0, 20).map((command, index) => <li key={`${command.command}-${index}`}><code className="block truncate text-xs" title={command.command}>{shortCommand(command.command)}</code></li>)}
                        </ul>
                    </CollapsibleContent>
                </Collapsible>
            ) : null}

            {!live && flow ? (
                <Collapsible>
                    <CollapsibleTrigger asChild><Button variant="ghost" size="xs" className="text-muted-foreground">Shape of the run</Button></CollapsibleTrigger>
                    <CollapsibleContent><div className="pt-2"><Mermaid code={flow} /></div></CollapsibleContent>
                </Collapsible>
            ) : null}
        </div>
    );
}
