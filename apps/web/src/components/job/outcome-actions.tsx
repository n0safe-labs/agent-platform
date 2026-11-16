import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { DownloadIcon, SaveIcon, SearchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { canExplainFailure, canHandOff } from '@/lib/job-actions';
import type { Session } from '@/lib/session';
import { ExplainFailureButton, HandOffButton } from './failure-actions';

/** What the report download needs; the rest of the job is not its business. */
export interface ReportJob {
    id: string;
    state: string;
    issueTitle?: string | null;
    repositoryFullName?: string;
    agentProvider: string | null;
    agentModel: string | null;
    resultSummary: string | null;
    failureMessage: string | null;
    failureKind?: string | null;
    role?: string | null;
}

const titleOf = (job: ReportJob): string => job.issueTitle?.trim() || `${job.repositoryFullName ?? 'Job'} report`;

/** The report as a file: what happened, where, by whom, and the text the agent wrote. */
export function reportMarkdown(job: ReportJob, url?: string | null): string {
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
    const lines = [
        `# ${titleOf(job)}`,
        '',
        `- **Repository:** ${job.repositoryFullName ?? 'unknown'}`,
        `- **State:** ${job.state}`,
        `- **Provider:** ${provider || 'unknown'}`,
        `- **Job:** ${url || job.id}`,
        '',
        '## Result',
        '',
        job.resultSummary?.trim() || 'The job produced no result summary.',
        ...(job.failureMessage ? ['', `## Failure${job.failureKind ? ` (${job.failureKind})` : ''}`, '', job.failureMessage] : []),
    ];
    return `${lines.join('\n')}\n`;
}

function downloadMarkdown(job: ReportJob): void {
    const name = `${(job.issueTitle || job.repositoryFullName || 'job').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')}-${job.id.slice(0, 8)}.md`;
    const url = URL.createObjectURL(new Blob([reportMarkdown(job, `${window.location.origin}/jobs/${job.id}`)], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SaveReport({ job }: { job: ReportJob }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState(titleOf(job));
    const save = useMutation(
        orpc.jobActions.saveReport.mutationOptions({
            onSuccess: (result) => {
                toast.success(`Saved “${result.title}” to Project notes (${result.action})`);
                setOpen(false);
                void invalidateRouters(queryClient, 'knowledge');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (next) setTitle(titleOf(job)); }}>
            <DialogTrigger asChild>
                <Button size="xs" variant="outline" disabled={!canWrite}><SaveIcon />Save to Project notes</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Save to Project notes</DialogTitle>
                    <DialogDescription>The report becomes a page in this project’s notes, credited to this job. Saving again under the same title appends an agent note.</DialogDescription>
                </DialogHeader>
                <Field label="Title" hint="What people will search the notes for.">
                    <Input aria-label="Title" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} />
                </Field>
                <DialogFooter>
                    <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                    <LoadingButton loading={save.isPending} disabled={!title.trim()} onClick={() => save.mutate({ jobId: job.id, title: title.trim() })}>Save</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function InvestigateFailure({ jobId }: { jobId: string }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const investigate = useMutation(
        orpc.jobActions.investigateFailure.mutationOptions({
            onSuccess: ({ jobId: investigatorId, created }) => {
                toast.success(created ? 'Investigator started' : 'An investigator is already on this failure');
                void invalidateRouters(queryClient, 'agentJobs');
                void navigate({ to: '/jobs/$jobId', params: { jobId: investigatorId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <LoadingButton size="xs" variant="outline" loading={investigate.isPending} disabled={!canWrite} onClick={() => investigate.mutate({ jobId })}>
            <SearchIcon />Investigate this failure
        </LoadingButton>
    );
}

/** The actions that outlive the run: keep the report as a project note, download it, or hand the failure to an investigator. */
export function OutcomeActions({ job, live, session }: { job: ReportJob; live: boolean; session?: Pick<Session, 'items'> }) {
    const { canWrite } = useAuth();
    const hasReport = Boolean(job.resultSummary?.trim());
    const explainable = canExplainFailure(job);
    const fixable = canHandOff(job);
    const download = !live && (hasReport || Boolean(job.failureMessage));
    if (!download && !explainable && !fixable) return null;
    return (
        <div className="flex flex-wrap gap-2">
            {job.state === 'SUCCEEDED' && hasReport ? <SaveReport job={job} /> : null}
            {download ? <Button size="xs" variant="outline" onClick={() => downloadMarkdown(job)}><DownloadIcon />Download Markdown</Button> : null}
            {explainable ? <ExplainFailureButton job={job} session={session} /> : null}
            {fixable ? <HandOffButton job={job} canWrite={canWrite} /> : null}
            {job.state === 'FAILED' ? <InvestigateFailure jobId={job.id} /> : null}
        </div>
    );
}
