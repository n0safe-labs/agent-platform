import { CheckCircle2Icon, CircleDashedIcon, ListChecksIcon, XCircleIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { duration } from '@/lib/format';
import type { Session } from '@/lib/session';
import { checkOutcomes, type JobCheck } from './compare/model';

const ICON = {
    passed: <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />,
    failed: <XCircleIcon className="size-4 text-destructive" aria-hidden="true" />,
    skipped: <CircleDashedIcon className="size-4 text-muted-foreground" aria-hidden="true" />,
    unknown: <CircleDashedIcon className="size-4 text-warning" aria-hidden="true" />,
};

const TONE = { passed: 'border-success/40 text-success', failed: 'border-destructive/40 text-destructive', skipped: 'text-muted-foreground', unknown: 'border-warning/40 text-warning' } as const;

/** What the job reported as checks: validator entries, publication, failed calls and whether a result was recorded. */
export function ChecksPanel({ job, session }: { job: JobDetail; session: Session }) {
    const checks: JobCheck[] = [...checkOutcomes(job)];
    if (session.toolErrors) checks.push({ name: 'Tool calls', status: 'failed', detail: `${session.toolErrors} failed or denied` });
    if (job.failureKind || job.failureMessage) checks.push({ name: 'Run outcome', status: 'failed', detail: job.failureMessage ?? job.failureKind ?? '' });

    return (
        <section className="grid min-w-0 gap-3" aria-label="Job checks">
            <div className="flex flex-wrap items-center gap-2">
                <ListChecksIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Checks</h3>
                {checks.length ? (
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                        {checks.filter((check) => check.status === 'passed').length} passed · {checks.filter((check) => check.status === 'failed').length} failed
                        {job.durationMs !== null ? ` · ${duration(job.durationMs)}` : ''}
                        <DataSourceBadge source="measured" detail="Outcomes reported by the job's validators and the platform." />
                    </span>
                ) : null}
            </div>
            {checks.length ? (
                <ul className="grid gap-1">
                    {checks.map((check) => (
                        <li key={check.name} className="flex min-w-0 items-start gap-2 rounded-md border bg-card px-2.5 py-2">
                            {ICON[check.status]}
                            <div className="min-w-0 flex-1">
                                <p className="break-words text-sm">{check.name}</p>
                                {check.detail ? <p className="break-words text-xs text-muted-foreground">{check.detail}</p> : null}
                            </div>
                            <Badge variant="outline" className={`shrink-0 ${TONE[check.status]}`}>{check.status}</Badge>
                        </li>
                    ))}
                </ul>
            ) : (
                <EmptyState
                    icon={<ListChecksIcon />}
                    title="No checks yet"
                    action={<Button size="xs" variant="outline" asChild><a href="?tab=logs">See the event log</a></Button>}
                >
                    Validation entries, publication and failed calls appear here when the job reports them.
                </EmptyState>
            )}
        </section>
    );
}
