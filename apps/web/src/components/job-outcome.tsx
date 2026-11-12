import { useMemo } from 'react';
import { CheckCircle2Icon, ChevronRightIcon, CircleXIcon, ExternalLinkIcon, FileTextIcon, GitPullRequestIcon, ListChecksIcon, TerminalIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { EmptyState, StatusBadge } from '@/components/app/kit';
import { Mermaid, RichText } from '@/components/rich-text';
import { duration, STATE_META } from '@/lib/format';
import { finalText, sessionActivity, type Session } from '@/lib/session';

type OutcomeJob = {
    state: string;
    agentProvider: string | null;
    agentModel: string | null;
    resultSummary: string | null;
    failureMessage: string | null;
    durationMs: number | null;
    startedAt: string | null;
    role?: string | null;
    pullRequestUrl?: string | null;
    codePlugin?: string;
    repositoryFullName?: string;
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

/**
 * The end state, in the shape of a good review: what was asked, what the agent concluded, what it touched and how it
 * checked it. The session stays one click away for the full transcript.
 */
export function JobOutcome({ job, session, live, onOpenSession }: { job: OutcomeJob; session: Session; live: boolean; onOpenSession: () => void }) {
    const activity = useMemo(() => sessionActivity(session), [session]);
    const final = (job.resultSummary ?? '').trim() || finalText(session);
    const meta = STATE_META[job.state] ?? { label: job.state, tone: 'plain' as const };
    const took = job.durationMs !== null ? duration(job.durationMs) : job.startedAt && live ? `${duration(Date.now() - new Date(job.startedAt).getTime())} so far` : null;
    const checks = activity.commands.filter((entry) => isCheckCommand(entry.command));
    const otherCommands = activity.commands.filter((entry) => !isCheckCommand(entry.command));
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
    // A run's shape, drawn from what actually happened: no invented steps, no AI call to explain it.
    const phases = [
        { id: 'explore', label: `Explored · ${activity.tools.filter((tool) => /read|search|list|glob|grep/i.test(tool.name)).reduce((sum, tool) => sum + tool.count, 0)} calls` },
        activity.files.some((file) => file.edits) ? { id: 'change', label: `Changed · ${activity.files.filter((file) => file.edits).length} file${activity.files.filter((file) => file.edits).length === 1 ? '' : 's'}` } : null,
        activity.commands.length ? { id: 'run', label: `Ran · ${activity.commands.length} command${activity.commands.length === 1 ? '' : 's'}` } : null,
        checks.length ? { id: 'verify', label: `Verified · ${checks.length} check${checks.length === 1 ? '' : 's'}` } : null,
        job.pullRequestUrl ? { id: 'publish', label: 'Draft pull/merge request' } : null,
    ].filter((phase): phase is { id: string; label: string } => Boolean(phase && !phase.label.includes('· 0 ')));
    const flow = phases.length > 1
        ? `flowchart LR\n  start["Task"]\n${phases.map((phase, index) => `  ${index === 0 ? 'start' : phases[index - 1].id} --> ${phase.id}["${phase.label.replace(/"/g, '')}"]`).join('\n')}`
        : '';
    // A real command can be a 40-line heredoc; the list is for scanning, the title keeps the whole thing.
    const shortCommand = (command: string) => command.split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 150);

    const chips = [
        { icon: <TerminalIcon className="size-3.5" />, label: `${activity.commands.length} command${activity.commands.length === 1 ? '' : 's'}` },
        { icon: <FileTextIcon className="size-3.5" />, label: `${activity.files.length} file${activity.files.length === 1 ? '' : 's'} touched` },
        { icon: <ListChecksIcon className="size-3.5" />, label: `${activity.tools.reduce((sum, tool) => sum + tool.count, 0)} tool calls` },
    ];

    const extras = extraPublications(job.validation);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Outcome</CardTitle>
                <CardDescription>{live ? 'Live · the agent is working' : 'What the agent concluded and did'}</CardDescription>
                <CardAction>
                    <Button size="sm" variant="outline" onClick={onOpenSession}>Open session <ChevronRightIcon /></Button>
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
                    <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                    {took ? <span>{took}</span> : null}
                    {provider ? <span>· {provider}</span> : null}
                </div>

                {job.pullRequestUrl || extras.length ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-medium">Pull/merge requests</h3>
                        <ul className="grid gap-2">
                            {job.pullRequestUrl ? (
                                <PublicationRow repository={job.repositoryFullName ?? 'Main repository'} platform={job.codePlugin} url={job.pullRequestUrl} />
                            ) : null}
                            {extras.map((extra) => (
                                <PublicationRow key={`${extra.codePlugin}:${extra.repository}`} repository={extra.repository} platform={extra.codePlugin} url={extra.pullRequestUrl} branch={extra.branchName} files={extra.changedFiles} skipped={extra.skippedReason} error={extra.error} />
                            ))}
                        </ul>
                    </section>
                ) : null}

                {final ? (
                    <RichText markdown={final} />
                ) : (
                    <EmptyState icon={<FileTextIcon />} title={live ? 'Waiting for the agent’s first answer' : 'The agent produced no final answer'}>
                        {live ? 'It will appear here as soon as the agent writes it.' : job.failureMessage ?? 'The run ended before the agent wrote a summary.'}
                    </EmptyState>
                )}

                {activity.tools.length ? (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                        {chips.map((chip) => (
                            <span key={chip.label} className="flex items-center gap-1.5">{chip.icon}{chip.label}</span>
                        ))}
                    </div>
                ) : null}

                {!live && flow ? <Mermaid code={flow} /> : null}

                {activity.files.length ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-medium">Files the agent worked on</h3>
                        <ul className="grid gap-1 rounded-md border p-2 text-sm">
                            {activity.files.slice(0, 20).map((file) => (
                                <li key={file.path} className="flex flex-wrap items-center justify-between gap-x-3">
                                    <code className="min-w-0 break-all text-xs">{file.path}</code>
                                    <span className="text-xs text-muted-foreground">
                                        {[file.edits ? `${file.edits} edit${file.edits === 1 ? '' : 's'}` : '', file.reads ? `${file.reads} read${file.reads === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}
                                    </span>
                                </li>
                            ))}
                            {activity.files.length > 20 ? <li className="text-xs text-muted-foreground">+{activity.files.length - 20} more</li> : null}
                        </ul>
                    </section>
                ) : null}

                {checks.length ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-medium">Checks it ran</h3>
                        <ul className="grid gap-1 rounded-md border p-2">
                            {checks.slice(0, 12).map((check, index) => (
                                <li key={`${check.command}-${index}`} className="flex items-center gap-2">
                                    {check.ok ? <CheckCircle2Icon className="size-3.5 shrink-0 text-success" /> : <CircleXIcon className="size-3.5 shrink-0 text-destructive" />}
                                    <code className="min-w-0 truncate text-xs" title={check.command}>{shortCommand(check.command)}</code>
                                </li>
                            ))}
                        </ul>
                    </section>
                ) : null}

                {otherCommands.length ? (
                    <Collapsible>
                        <CollapsibleTrigger asChild>
                            <Button variant="ghost" size="xs" className="text-muted-foreground">Other commands ({otherCommands.length})</Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                            <ul className="mt-2 grid gap-1 rounded-md border p-2">
                                {otherCommands.slice(0, 20).map((command, index) => (
                                    <li key={`${command.command}-${index}`}>
                                        <code className="block truncate text-xs" title={command.command}>{shortCommand(command.command)}</code>
                                    </li>
                                ))}
                            </ul>
                        </CollapsibleContent>
                    </Collapsible>
                ) : null}
            </CardContent>
        </Card>
    );
}

function PublicationRow({ repository, platform, url, branch, files, skipped, error }: { repository: string; platform?: string; url?: string; branch?: string; files?: number; skipped?: string; error?: string }) {
    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
            <GitPullRequestIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-all font-medium">{repository}</span>
            {platform ? <Badge variant="outline">{platform}</Badge> : null}
            {files !== undefined ? <span className="text-xs text-muted-foreground">{files} file{files === 1 ? '' : 's'}</span> : null}
            {branch ? <code className="text-xs text-muted-foreground">{branch}</code> : null}
            {error ? <span className="text-xs text-destructive">{error}</span> : skipped ? <span className="text-xs text-muted-foreground">Skipped: {skipped}</span> : null}
            {url ? (
                <Button asChild variant="outline" size="xs" className="ml-auto">
                    <a href={url} target="_blank" rel="noreferrer">Open <ExternalLinkIcon /></a>
                </Button>
            ) : null}
        </li>
    );
}
