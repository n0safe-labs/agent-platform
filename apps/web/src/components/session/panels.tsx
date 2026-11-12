import { useState } from 'react';
import { BugIcon, CircleXIcon, ClockIcon, ExternalLinkIcon, FileDiffIcon, FileTextIcon, GitPullRequestIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { EmptyState } from '@/components/app/kit';
import { eventKind, relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { type JobEvent, type RepoChanges } from '@/lib/session';
import { extraPublications } from '@/components/job-outcome';
import { CodeBlock } from './tool-call';
import type { JobDetail } from './use-job-session';

const LEVEL: Record<string, { icon: typeof InfoIcon; className: string }> = {
    debug: { icon: BugIcon, className: 'text-muted-foreground' },
    info: { icon: InfoIcon, className: 'text-info' },
    warn: { icon: TriangleAlertIcon, className: 'text-warning' },
    error: { icon: CircleXIcon, className: 'text-destructive' },
};

const SHOWN = 300;

/** Every event of the job, for debugging: level, relative and absolute time, and the raw payload. */
export function TimelinePanel({ events, now }: { events: JobEvent[]; now: number }) {
    const [all, setAll] = useState(false);
    if (!events.length) return <EmptyState icon={<ClockIcon />} title="No events yet" />;
    const rows = all ? events : events.slice(-SHOWN);
    return (
        <div className="grid gap-1">
            {rows.length < events.length ? <Button size="xs" variant="outline" className="justify-self-start" onClick={() => setAll(true)}>Show {events.length - rows.length} earlier events</Button> : null}
            <ol className="grid gap-0.5">
                {rows.map((event) => {
                    const level = LEVEL[event.level] ?? LEVEL.info;
                    const Icon = level.icon;
                    const kind = eventKind(event.type, event.level);
                    const hasPayload = Boolean(event.payload && Object.keys(event.payload).length);
                    return (
                        <li key={event.id}>
                            <Collapsible>
                                <CollapsibleTrigger disabled={!hasPayload} className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent">
                                    <Icon className={cn('mt-0.5 size-3.5 shrink-0', level.className)} aria-label={event.level} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm">{kind.title}</span>
                                        {event.message && event.message !== kind.title ? <span className="block break-words text-xs text-muted-foreground">{event.message}</span> : null}
                                        <span className="block font-mono text-[11px] text-muted-foreground/70">{event.type}</span>
                                    </span>
                                    <time className="shrink-0 text-right text-xs text-muted-foreground" dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>
                                        {relativeTime(event.createdAt, now)}
                                        <span className="block text-[11px] text-muted-foreground/70">{new Date(event.createdAt).toLocaleTimeString()}</span>
                                    </time>
                                </CollapsibleTrigger>
                                {hasPayload ? <CollapsibleContent><div className="px-6 pb-2"><CodeBlock title="Payload" text={JSON.stringify(event.payload, null, 2)} /></div></CollapsibleContent> : null}
                            </Collapsible>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}

const STATUS = {
    added: { label: 'A', title: 'Added', className: 'bg-success/15 text-success' },
    modified: { label: 'M', title: 'Modified', className: 'bg-warning/15 text-warning' },
    deleted: { label: 'D', title: 'Deleted', className: 'bg-destructive/15 text-destructive' },
} as const;

function RepoChangesBlock({ entry, platform, url }: { entry: RepoChanges; platform?: string; url?: string }) {
    const additions = entry.files.reduce((sum, file) => sum + file.additions, 0);
    const deletions = entry.files.reduce((sum, file) => sum + file.deletions, 0);
    const max = Math.max(1, ...entry.files.map((file) => file.additions + file.deletions));
    return (
        <section className="grid gap-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <FileDiffIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="min-w-0 break-all text-sm font-medium">{entry.repository}</h3>
                {platform ? <Badge variant="outline">{platform}</Badge> : null}
                <span className="text-xs text-muted-foreground">{entry.total} file{entry.total === 1 ? '' : 's'}</span>
                <span className="text-xs text-success">+{additions}</span>
                <span className="text-xs text-destructive">-{deletions}</span>
                {url ? (
                    <Button asChild variant="outline" size="xs" className="ml-auto">
                        <a href={url} target="_blank" rel="noreferrer"><GitPullRequestIcon /> Pull/merge request <ExternalLinkIcon /></a>
                    </Button>
                ) : null}
            </div>
            <ul className="grid gap-1">
                {entry.files.map((file) => {
                    const status = STATUS[file.status];
                    const width = ((file.additions + file.deletions) / max) * 100;
                    const addShare = file.additions + file.deletions ? (file.additions / (file.additions + file.deletions)) * 100 : 0;
                    return (
                        <li key={file.path} className="flex items-center gap-2 text-xs">
                            <span className={cn('flex size-5 shrink-0 items-center justify-center rounded font-mono font-medium', status.className)} title={status.title}>{status.label}</span>
                            <code className="min-w-0 flex-1 break-all" title={file.path}>{file.path}</code>
                            {file.binary ? (
                                <Badge variant="secondary">binary</Badge>
                            ) : (
                                <>
                                    <span className="hidden h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:block" aria-hidden="true">
                                        <span className="flex h-full" style={{ width: `${Math.max(width, 6)}%` }}>
                                            <span className="h-full bg-success" style={{ width: `${addShare}%` }} />
                                            <span className="h-full flex-1 bg-destructive" />
                                        </span>
                                    </span>
                                    <span className="w-16 shrink-0 text-right tabular-nums"><span className="text-success">+{file.additions}</span> <span className="text-destructive">-{file.deletions}</span></span>
                                </>
                            )}
                        </li>
                    );
                })}
            </ul>
            {entry.total > entry.files.length ? <p className="text-xs text-muted-foreground">+{entry.total - entry.files.length} more files not listed</p> : null}
        </section>
    );
}

/** What the agent changed, per repository, with the pull/merge request each landed in. */
export function ChangesPanel({ changes, job }: { changes: RepoChanges[]; job: JobDetail }) {
    if (!changes.length) return <EmptyState icon={<FileTextIcon />} title="No file changes recorded">Changes appear here once the agent's work is collected for publication.</EmptyState>;
    const extras = extraPublications(job.validation);
    return (
        <div className="grid gap-3">
            {changes.map((entry) => {
                const main = entry.repository === job.repositoryFullName;
                const extra = extras.find((item) => item.repository === entry.repository);
                return <RepoChangesBlock key={entry.repository} entry={entry} platform={main ? job.codePlugin : (entry.codePlatform ?? extra?.codePlugin)} url={main ? (job.pullRequestUrl ?? undefined) : extra?.pullRequestUrl} />;
            })}
        </div>
    );
}

/** The exact instructions the agent was sent. */
export function PromptPanel({ prompt }: { prompt: string | null }) {
    if (!prompt) return <EmptyState icon={<FileTextIcon />} title="Instructions not stored">The agent's full instructions were not recorded for this job.</EmptyState>;
    return <CodeBlock title="Instructions sent to the agent" text={prompt} />;
}
