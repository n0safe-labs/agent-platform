import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GitCompareArrowsIcon, RotateCcwIcon, SquareIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ConfirmDialog, Notice } from '@/components/app/kit';
import { client, invalidateRouters } from '@/lib/api';
import { cancellable, retryable, type JobListRow } from '@/lib/job-list';

const label = (row: JobListRow) => row.issueTitle ?? row.sourceRef;

/**
 * The bar above the table once rows are ticked: retry or cancel the eligible ones one after another, or compare two.
 * The calls run sequentially so a large selection cannot flood the API; failures are reported per job.
 */
export function ListBulkActions({ rows, selected, onClear, onCompare }: {
    rows: JobListRow[];
    selected: string[];
    onClear: () => void;
    onCompare: () => void;
}) {
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState<'retry' | 'cancel' | null>(null);
    const [summary, setSummary] = useState<{ verb: string; total: number; failures: string[] } | null>(null);

    const chosen = rows.filter((row) => selected.includes(row.id));
    const retries = chosen.filter(retryable);
    const cancels = chosen.filter(cancellable);
    if (!chosen.length) return null;

    const run = async (action: 'retry' | 'cancel') => {
        const targets = action === 'retry' ? retries : cancels;
        if (!targets.length) return;
        setBusy(action);
        setSummary(null);
        const failures: string[] = [];
        for (const row of targets) {
            try {
                await (action === 'retry' ? client.agentJobs.retry({ jobId: row.id }) : client.agentJobs.cancel({ jobId: row.id }));
            } catch (error) {
                failures.push(`${label(row)}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        // One refresh after the whole batch, not one per job.
        await invalidateRouters(queryClient, 'agentJobs');
        setBusy(null);
        setSummary({ verb: action === 'retry' ? 'retried' : 'cancelled', total: targets.length, failures });
        if (!failures.length) onClear();
    };

    return (
        <div className="mb-3 grid gap-2">
            <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5" role="toolbar" aria-label="Bulk actions">
                <span className="text-sm font-medium">{chosen.length} selected</span>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={onClear}>
                    <XIcon />Clear
                </Button>
                <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
                <ConfirmDialog
                    title={`Retry ${retries.length} job${retries.length === 1 ? '' : 's'}?`}
                    description="Each starts a fresh run from the same task. Jobs that are still running are left alone."
                    confirmLabel="Retry"
                    onConfirm={() => void run('retry')}
                >
                    <Button size="sm" variant="outline" disabled={!retries.length || busy !== null} title={retries.length ? undefined : 'No finished job is selected'}>
                        <RotateCcwIcon />Retry{retries.length ? ` ${retries.length}` : ''}
                    </Button>
                </ConfirmDialog>
                <ConfirmDialog
                    title={`Cancel ${cancels.length} job${cancels.length === 1 ? '' : 's'}?`}
                    description="The agents stop where they are. Work they did not publish is lost."
                    confirmLabel="Cancel the jobs"
                    destructive
                    onConfirm={() => void run('cancel')}
                >
                    <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={!cancels.length || busy !== null} title={cancels.length ? undefined : 'No unfinished job is selected'}>
                        <SquareIcon />Cancel{cancels.length ? ` ${cancels.length}` : ''}
                    </Button>
                </ConfirmDialog>
                <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
                <Button size="sm" variant="outline" disabled={chosen.length !== 2 || busy !== null} title={chosen.length === 2 ? 'Compare these two runs side by side' : 'Select exactly two jobs to compare'} onClick={onCompare}>
                    <GitCompareArrowsIcon />Compare
                </Button>
                {busy ? <span className="text-xs text-muted-foreground">Working…</span> : null}
            </div>
            {summary ? (
                summary.failures.length ? (
                    <Notice tone="err" title={`${summary.failures.length} of ${summary.total} could not be ${summary.verb}`}>
                        <ul className="list-disc pl-4">
                            {summary.failures.slice(0, 3).map((failure) => <li key={failure}>{failure}</li>)}
                        </ul>
                        {summary.failures.length > 3 ? <p>…and {summary.failures.length - 3} more.</p> : null}
                    </Notice>
                ) : (
                    <Notice tone="ok" title={`${summary.total} job${summary.total === 1 ? '' : 's'} ${summary.verb}`} />
                )
            ) : null}
        </div>
    );
}
