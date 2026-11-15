import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ActivityIcon, CheckIcon, ChevronRightIcon, KeyRoundIcon } from 'lucide-react';
import type { z } from 'zod';
import type { capabilityPayloadSchema } from '@agent-platform/api-contracts';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { ConfirmDialog, EmptyState, LoadingButton, StatusBadge, toast, type Tone } from '@/components/app/kit';
import { AccessPanel } from '@/components/session/access';
import { PromptPanel, TimelinePanel } from '@/components/session/panels';
import { RelTime } from '@/components/session/rel-time';
import type { AccessRequest, JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { deriveActivity } from '@/lib/job-view';
import type { JobEvent, Session } from '@/lib/session';
import { cn } from '@/lib/utils';

const TONE: Record<string, string> = { ok: 'bg-success', err: 'bg-destructive', warn: 'bg-warning', info: 'bg-info', plain: 'bg-muted-foreground' };
const STATUS: Record<string, { label: string; tone: Tone }> = { pending: { label: 'Pending', tone: 'warn' }, approved: { label: 'Approved', tone: 'ok' }, denied: { label: 'Denied', tone: 'err' } };

/** What a capability request asks for, in a few words (the payload is one loose object). */
type CapabilityPayload = z.infer<typeof capabilityPayloadSchema>;

export function describeRequest(kind: string, payload: CapabilityPayload): string {
    switch (kind) {
        case 'web_host': return `Web access: ${(payload.hosts ?? []).join(', ') || 'hosts'}`;
        case 'budget': return `More budget: ${[payload.steps ? `${payload.steps} steps` : '', payload.minutes ? `${payload.minutes} minutes` : ''].filter(Boolean).join(', ') || 'steps or time'}`;
        case 'secret': return `Credential: ${payload.name ?? 'a secret'}`;
        case 'tool': return `Tool server: ${payload.server ?? 'an MCP server'}`;
        case 'resources': return `A bigger worker${payload.cpus ? `: ${payload.cpus} CPUs` : ''}${payload.memoryMb ? `, ${payload.memoryMb} MB` : ''}`;
        case 'action': return `Platform action: ${payload.tool ?? 'a tool'}${payload.target ? ` on ${payload.target}` : ''}`;
        case 'approval': return `Approval: ${payload.action ?? 'a risky action'}`;
        default: return kind;
    }
}

function CapabilityRequests({ jobId }: { jobId: string }) {
    const queryClient = useQueryClient();
    const { isMember, isAdmin } = useAuth();
    // The overview is every request of the workspace; this job's are picked out here.
    const overview = useQuery({ ...orpc.capabilities.overview.queryOptions({ input: {} }), enabled: isMember, refetchInterval: 15_000, select: (data) => data.requests.filter((request) => request.jobId === jobId) });
    const decide = useMutation(
        orpc.capabilities.decide.mutationOptions({
            onSuccess: ({ request }) => {
                toast[request.status === 'denied' ? 'info' : 'success'](request.status === 'denied' ? 'Request denied' : 'Request approved for this job');
                void invalidateRouters(queryClient, 'capabilities', 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const requests = overview.data ?? [];
    if (!requests.length) return null;
    return (
        <section className="grid gap-2">
            <h3 className="text-sm font-medium">Capability requests</h3>
            <ul className="grid gap-2">
                {requests.map((request) => {
                    const status = STATUS[request.status] ?? STATUS.pending;
                    return (
                        <li key={request.id} className="grid gap-1.5 rounded-md border bg-card p-2.5 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                                <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                <span className="min-w-0 flex-1 break-words font-medium">{describeRequest(request.kind, request.payload)}</span>
                                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                            </div>
                            {request.reason ? <p className="text-xs text-muted-foreground">{request.reason}</p> : null}
                            {request.status !== 'pending' ? (
                                <p className="text-xs text-muted-foreground">{request.decidedBy ? `By ${request.decidedBy}` : 'Decided'} · <RelTime iso={request.decidedAt} />{request.duration ? ` · for ${request.duration === 'job' ? 'this job' : request.duration}` : ''}</p>
                            ) : isAdmin ? (
                                <div className="flex flex-wrap gap-2">
                                    <LoadingButton size="sm" loading={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, duration: 'job', note: '' })}><CheckIcon />Approve for this job</LoadingButton>
                                    <ConfirmDialog title="Deny this request?" description="The agent continues without it." confirmLabel="Deny" destructive onConfirm={() => decide.mutate({ id: request.id, approve: false, duration: 'job', note: '' })}>
                                        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={decide.isPending}>Deny</Button>
                                    </ConfirmDialog>
                                </div>
                            ) : <p className="text-xs text-muted-foreground">Waiting for an administrator to decide.</p>}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger className="flex items-center gap-1.5 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRightIcon className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />{title}
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">{open ? children : null}</CollapsibleContent>
        </Collapsible>
    );
}

/** Around the agent: orchestrator notes, claims, requests and who decided them; the raw timeline and the instructions are folded below. */
export function ActivityPanel({ job, session, events, requests, now }: { job: JobDetail; session: Session; events: JobEvent[]; requests: AccessRequest[]; now: number }) {
    const feed = deriveActivity(events);
    return (
        <div className="grid gap-5">
            <section className="grid gap-2">
                <h3 className="text-sm font-medium">Messages and decisions</h3>
                {feed.length ? (
                    <ol className="grid gap-2">
                        {feed.slice(0, 40).map((entry) => (
                            <li key={entry.id} className="flex items-start gap-2 text-sm">
                                <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', TONE[entry.tone])} aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                    <span className="block font-medium">{entry.title}</span>
                                    {entry.message ? <span className="block break-words text-xs text-muted-foreground">{entry.message}</span> : null}
                                </span>
                                <RelTime iso={entry.at} className="shrink-0 text-[11px] text-muted-foreground" />
                            </li>
                        ))}
                        {feed.length > 40 ? <li className="text-xs text-muted-foreground">+{feed.length - 40} earlier in the timeline</li> : null}
                    </ol>
                ) : (
                    <EmptyState icon={<ActivityIcon />} title="Nothing yet">The orchestrator, claims, requests and decisions for this job show up here.</EmptyState>
                )}
            </section>
            <CapabilityRequests jobId={job.id} />
            <AccessPanel requests={requests} session={session} />
            <Fold title="Instructions sent to the agent"><PromptPanel prompt={session.task ?? job.prompt} /></Fold>
            <Fold title="Raw timeline"><TimelinePanel events={events} now={now} /></Fold>
        </div>
    );
}
