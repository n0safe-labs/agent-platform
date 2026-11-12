import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, ShieldQuestionIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ConfirmDialog, EmptyState, LoadingButton, StatusBadge, toast, type Tone } from '@/components/app/kit';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import type { Session } from '@/lib/session';
import type { AccessRequest } from './use-job-session';

const ACCESS_STATUS: Record<AccessRequest['status'], { label: string; tone: Tone }> = {
    pending: { label: 'Pending', tone: 'warn' },
    approved: { label: 'Approved', tone: 'ok' },
    denied: { label: 'Denied', tone: 'err' },
};

/** One repository the agent asked for. Admins decide here; everyone else reads. */
export function AccessRequestCard({ request }: { request: AccessRequest }) {
    const queryClient = useQueryClient();
    const { isAdmin } = useAuth();
    const decide = useMutation(
        orpc.projects.decideAccessRequest.mutationOptions({
            onSuccess: ({ request: decided }, variables) => {
                // Deciding the last pending request re-queues the job on the server.
                toast[decided.status === 'denied' ? 'info' : 'success'](
                    decided.status === 'denied' ? `Access to ${decided.repository} denied` : variables.remember ? `${decided.repository} added to the project` : `Access to ${decided.repository} approved for this job`,
                );
                void invalidateRouters(queryClient, 'projects', 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const status = ACCESS_STATUS[request.status];
    return (
        <div className="grid gap-2 rounded-md border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-all text-sm font-medium">{request.repository}</span>
                <Badge variant="outline">{request.codePlugin}</Badge>
                <Badge variant={request.access === 'write' ? 'secondary' : 'outline'}>{request.access === 'write' ? 'Write' : 'Read'}</Badge>
                <StatusBadge tone={status.tone} className="ml-auto">{status.label}</StatusBadge>
            </div>
            <p className="text-sm text-muted-foreground">{request.reason}</p>
            {request.status !== 'pending' ? (
                <p className="text-xs text-muted-foreground">
                    {request.status === 'approved' ? 'Approved' : 'Denied'}
                    {request.decidedBy ? ` by ${request.decidedBy}` : ''}
                    {request.decidedAt ? ` ${relativeTime(request.decidedAt)}` : ''}
                    {request.status === 'approved' && request.remember ? ' · added to the project' : ''}
                </p>
            ) : isAdmin ? (
                <div className="flex flex-wrap gap-2">
                    <LoadingButton size="sm" loading={decide.isPending} disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, remember: false })}>
                        <CheckIcon /> Approve for this job
                    </LoadingButton>
                    <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, remember: true })}>
                        Approve for the project
                    </Button>
                    <ConfirmDialog title={`Deny access to ${request.repository}?`} description="The agent continues without this repository." confirmLabel="Deny" destructive onConfirm={() => decide.mutate({ id: request.id, approve: false, remember: false })}>
                        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={decide.isPending}>Deny</Button>
                    </ConfirmDialog>
                </div>
            ) : (
                <p className="text-xs text-muted-foreground">Waiting for an administrator to decide.</p>
            )}
        </div>
    );
}

/** Repository access requests and decisions, plus the repositories the workspace was seeded with. */
export function AccessPanel({ requests, session }: { requests: AccessRequest[]; session: Session }) {
    return (
        <div className="grid gap-4">
            <section className="grid gap-2">
                <h3 className="text-sm font-medium">Repositories in the workspace</h3>
                {session.seeded.length ? (
                    <ul className="grid gap-1.5">
                        {session.seeded.map((entry) => (
                            <li key={`${entry.codePlatform}:${entry.repository}`} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                                <span className="min-w-0 break-all">{entry.repository}</span>
                                {entry.codePlatform ? <Badge variant="outline">{entry.codePlatform}</Badge> : null}
                                {entry.access ? <Badge variant="secondary">{entry.access}</Badge> : null}
                                {entry.via ? <span className="text-xs text-muted-foreground">via {entry.via}</span> : null}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">No checkout was recorded for this job yet.</p>
                )}
            </section>
            <section className="grid gap-2">
                <h3 className="text-sm font-medium">Access requests</h3>
                {requests.length ? requests.map((request) => <AccessRequestCard key={request.id} request={request} />) : <EmptyState icon={<ShieldQuestionIcon />} title="No access requests">The agent has not asked for more repositories.</EmptyState>}
            </section>
        </div>
    );
}
