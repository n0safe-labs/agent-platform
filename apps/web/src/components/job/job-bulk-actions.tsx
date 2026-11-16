import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyIcon, RotateCcwIcon, SquareIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ConfirmDialog, Notice, toast } from '@/components/app/kit';
import { client, invalidateRouters, orpc } from '@/lib/api';
import { latestToolErrors } from '@/lib/job-actions';
import { bulkCancelTargets, bulkRetryTargets, failureBundle, retryEligible, siblingsOf, type BulkJob } from '@/lib/job-bulk';
import type { JobDetail } from '@/components/session/use-job-session';
import type { Session } from '@/lib/session';

const label = (job: BulkJob) => job.issueTitle ?? job.sourceRef ?? job.id;

/**
 * The job page's bulk actions: retry a finished sibling, cancel the sub-agents still running, or copy the failure with
 * its last errors and links. Calls run one at a time so a large family cannot flood the API.
 */
export function JobBulkActions({ job, children, parent, session, canWrite }: {
    job: JobDetail;
    children: JobDetail[];
    parent: JobDetail | null;
    session: Pick<Session, 'items'>;
    canWrite: boolean;
}) {
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState<'retry' | 'cancel' | null>(null);
    const [report, setReport] = useState<{ verb: string; total: number; failures: string[] } | null>(null);
    // The family is bounded to the recent page of this repository; a sub-agent's siblings all share its parent.
    const siblingsQuery = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { repositoryFullName: job.repositoryFullName, limit: 100 } }), staleTime: 30_000 });
    const siblings = siblingsOf(job as BulkJob, (siblingsQuery.data?.jobs ?? []) as BulkJob[]);
    const retries = bulkRetryTargets(siblings);
    const cancels = bulkCancelTargets(children as BulkJob[]);
    const canCopy = Boolean(job.failureKind || job.failureMessage);
    if (!siblings.length && !children.length && !canCopy) return null;

    const run = async (action: 'retry' | 'cancel', targets: BulkJob[]) => {
        if (!targets.length) return;
        setBusy(action);
        setReport(null);
        const failures: string[] = [];
        for (const target of targets) {
            try {
                await (action === 'retry' ? client.agentJobs.retry({ jobId: target.id }) : client.agentJobs.cancel({ jobId: target.id }));
            } catch (error) {
                failures.push(`${label(target)}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        await invalidateRouters(queryClient, 'agentJobs');
        setBusy(null);
        setReport({ verb: action === 'retry' ? 'retried' : 'cancelled', total: targets.length, failures });
    };

    const copyBundle = () => {
        const origin = typeof window === 'undefined' ? '' : window.location.origin;
        const text = failureBundle(job as BulkJob, latestToolErrors(session.items), {
            jobUrl: `${origin}/jobs/${job.id}`,
            issueUrl: job.issueUrl,
            pullRequestUrl: job.pullRequestUrl,
            parentUrl: parent ? `${origin}/jobs/${parent.id}` : null,
            childUrls: children.filter((child) => !retryEligible(child)).map((child) => `${origin}/jobs/${child.id}`),
        });
        void navigator.clipboard?.writeText(text).then(() => toast.success('Failure bundle copied'), () => toast.error('Could not copy the bundle'));
    };

    return (
        <section className="grid gap-2" aria-label="Bulk job actions">
            <h3 className="text-sm font-medium">Family actions</h3>
            <div className="flex flex-wrap gap-1.5">
                <ConfirmDialog
                    title={`Retry ${retries.length} sibling${retries.length === 1 ? '' : 's'}?`}
                    description="Each starts a fresh run from the same task. Siblings still running are left alone."
                    confirmLabel="Retry"
                    onConfirm={() => void run('retry', retries)}
                >
                    <Button size="xs" variant="outline" disabled={!canWrite || !retries.length || busy !== null} title={retries.length ? 'Retry the finished jobs in this family' : 'No finished sibling to retry'}>
                        <RotateCcwIcon />Retry siblings{retries.length ? ` (${retries.length})` : ''}
                    </Button>
                </ConfirmDialog>
                <ConfirmDialog
                    title={`Cancel ${cancels.length} sub-agent${cancels.length === 1 ? '' : 's'}?`}
                    description="The sub-agents stop where they are. Work they did not publish is lost."
                    confirmLabel="Cancel the sub-agents"
                    destructive
                    onConfirm={() => void run('cancel', cancels)}
                >
                    <Button size="xs" variant="outline" className="text-destructive hover:text-destructive" disabled={!canWrite || !cancels.length || busy !== null} title={cancels.length ? 'Cancel every unfinished sub-agent' : 'No unfinished sub-agent'}>
                        <SquareIcon />Cancel children{cancels.length ? ` (${cancels.length})` : ''}
                    </Button>
                </ConfirmDialog>
                <Button size="xs" variant="outline" disabled={!canCopy} onClick={copyBundle} title="Copy the failure, its last errors and every link">
                    <CopyIcon />Copy failure bundle
                </Button>
                {busy ? <span className="text-xs text-muted-foreground">Working…</span> : null}
            </div>
            {!siblings.length && !children.length ? <p className="text-[11px] text-muted-foreground">No relatives on the recent page: no sibling to retry and no sub-agent to cancel.</p> : null}
            {report ? (
                report.failures.length ? (
                    <Notice tone="err" title={`${report.failures.length} of ${report.total} could not be ${report.verb}`}>
                        <ul className="list-disc pl-4">{report.failures.slice(0, 3).map((failure) => <li key={failure}>{failure}</li>)}</ul>
                    </Notice>
                ) : (
                    <Notice tone="ok" title={`${report.total} job${report.total === 1 ? '' : 's'} ${report.verb}`} />
                )
            ) : null}
        </section>
    );
}
