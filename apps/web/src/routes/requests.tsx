import { useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { CableIcon, ClockIcon, CpuIcon, ZapIcon, GaugeIcon, GlobeIcon, HandHelpingIcon, KeyRoundIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ConfirmDialog, EmptyState, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { DURATION_LABEL, KIND_LABEL, allowedDurations, deciderLabel, durationLabel, grantScopeLabel, headline, subject } from '@/lib/capabilities';
import type { CapabilityDuration, CapabilityKind } from '@/lib/capabilities';
import { relativeTime } from '@/lib/format';

export const Route = createFileRoute('/requests')({
    head: () => ({ meta: [{ title: 'Requests · Agent Platform' }] }),
    component: RequestsPage,
});

type Overview = InferContractRouterOutputs<AppContract>['capabilities']['overview'];
type CapRequest = Overview['requests'][number];
type Grant = Overview['grants'][number];
type Catalog = Overview['catalog'];

const KIND_ICON: Record<CapabilityKind, ReactNode> = {
    web_host: <GlobeIcon />,
    budget: <GaugeIcon />,
    secret: <KeyRoundIcon />,
    tool: <CableIcon />,
    approval: <ShieldAlertIcon />,
    resources: <CpuIcon />,
    action: <ZapIcon />,
};

function KindIcon({ kind }: { kind: CapabilityKind }) {
    return (
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4" aria-hidden="true">
            {KIND_ICON[kind]}
        </span>
    );
}

function RequestsPage() {
    const overview = useQuery({ ...orpc.capabilities.overview.queryOptions({ input: {} }), refetchInterval: 10_000 });
    const data = overview.data;
    const pending = (data?.requests ?? []).filter((request) => request.status === 'pending');
    const decided = (data?.requests ?? [])
        .filter((request) => request.status !== 'pending')
        .sort((a, b) => String(b.decidedAt ?? b.createdAt).localeCompare(String(a.decidedAt ?? a.createdAt)))
        .slice(0, 30);

    return (
        <div className="grid gap-8">
            <PageHeader
                title="Agent requests"
                description="What agents asked for beyond what they were given: web access, more budget, credentials, tools, a bigger worker, or your approval before a risky action. Nothing is granted until it is decided here or by a rule an operator set."
            />
            {overview.isLoading ? <ListSkeleton rows={3} /> : overview.isError || !data ? (
                <Notice tone="err" title="Could not load the requests">{overview.error?.message ?? 'No response.'}</Notice>
            ) : (
                <>
                    <section className="grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">Waiting for a decision{pending.length ? ` (${pending.length})` : ''}</h2>
                        <Pending requests={pending} catalog={data.catalog} />
                    </section>
                    <section className="grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">Active grants</h2>
                        <Grants grants={data.grants} />
                    </section>
                    <section className="grid gap-3">
                        <h2 className="text-lg font-semibold tracking-tight">What agents may ask for</h2>
                        <CatalogPanel catalog={data.catalog} />
                    </section>
                    <Recent requests={decided} />
                </>
            )}
        </div>
    );
}

function Pending({ requests, catalog }: { requests: CapRequest[]; catalog: Catalog }) {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const decide = useMutation(
        orpc.capabilities.decide.mutationOptions({
            onSuccess: (_, v) => toast.success(v.approve ? 'Approved; the job continues' : 'Denied'),
            // Another administrator may have been faster; the refetch shows the real state.
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'capabilities', 'agentJobs'),
        }),
    );
    if (!requests.length) return <EmptyState icon={<HandHelpingIcon />} title="Nothing waiting">When an agent asks for something it was not given, the request appears here.</EmptyState>;
    return (
        <div className="grid gap-4">
            {!isAdmin ? <Notice tone="info">Only administrators can decide. You can see what is waiting.</Notice> : null}
            {requests.map((request) => (
                <PendingCard
                    key={request.id}
                    request={request}
                    catalog={catalog}
                    isAdmin={isAdmin}
                    busy={decide.isPending && decide.variables?.id === request.id}
                    anyBusy={decide.isPending}
                    onDecide={(approve, duration, note) => decide.mutate({ id: request.id, approve, duration, note })}
                />
            ))}
        </div>
    );
}

/** Why a request cannot be approved as asked (the operator never made it requestable), or null. */
function blocker(request: CapRequest, catalog: Catalog): string | null {
    if (request.kind === 'secret' && !catalog.secrets.includes(request.payload.name ?? '')) return 'not requestable: ask an operator to add it to AGENT_REQUESTABLE_SECRETS';
    if (request.kind === 'tool' && !catalog.tools.includes(request.payload.server ?? '')) return 'not requestable: ask an operator to add this MCP server to the requestable tools';
    return null;
}

function PendingCard({ request, catalog, isAdmin, busy, anyBusy, onDecide }: { request: CapRequest; catalog: Catalog; isAdmin: boolean; busy: boolean; anyBusy: boolean; onDecide: (approve: boolean, duration: CapabilityDuration, note: string) => void }) {
    const [duration, setDuration] = useState<CapabilityDuration>('job');
    const [note, setNote] = useState('');
    const options = allowedDurations(request.kind);
    const blocked = blocker(request, catalog);
    const { payload } = request;

    return (
        <Card className="border-primary/30">
            <CardHeader>
                <div className="flex items-start gap-3">
                    <KindIcon kind={request.kind} />
                    <div className="min-w-0 flex-1">
                        <CardTitle className="break-words text-base leading-snug">{headline(request.kind, payload)}</CardTitle>
                        <CardDescription className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                            <Badge variant="outline">{KIND_LABEL[request.kind]}</Badge>
                            <Link to="/jobs/$jobId" params={{ jobId: request.jobId }} className="break-words underline underline-offset-4">{request.jobTitle || request.jobId}</Link>
                            <span className="inline-flex items-center gap-1"><ClockIcon className="size-3" />{relativeTime(request.createdAt)}</span>
                        </CardDescription>
                    </div>
                </div>
            </CardHeader>
            <CardContent className="grid gap-4">
                <blockquote className="border-l-2 pl-3 text-sm italic text-muted-foreground">{request.reason.trim() ? `“${request.reason}”` : 'No reason given'}</blockquote>

                {request.kind === 'approval' ? (
                    <div className="grid gap-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                        <div><span className="text-muted-foreground">Action: </span><span className="break-words font-medium">{payload.action ?? '—'}</span></div>
                        <div><span className="text-muted-foreground">Risk: </span><span className="break-words">{payload.risk?.trim() ? payload.risk : 'not stated'}</span></div>
                    </div>
                ) : null}
                {request.kind === 'action' ? (
                    <div className="grid gap-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
                        <div><span className="text-muted-foreground">Tool: </span><code className="break-words font-medium">{payload.tool ?? '—'}</code></div>
                        <div><span className="text-muted-foreground">Aimed at: </span><span className="break-words">{payload.target?.trim() ? payload.target : 'anywhere'}</span></div>
                    </div>
                ) : null}
                {request.kind === 'secret' ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{payload.name ?? '—'}</code>
                        {blocked ? <StatusBadge tone="err">{blocked}</StatusBadge> : <StatusBadge tone="ok">requestable</StatusBadge>}
                    </div>
                ) : null}
                {request.kind === 'secret' ? <Notice tone="warn">The agent will be able to read its value; only approve if you trust this job.</Notice> : null}
                {request.kind === 'tool' ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{subject('tool', payload)}</code>
                        {blocked ? <StatusBadge tone="err">{blocked}</StatusBadge> : <StatusBadge tone="ok">requestable</StatusBadge>}
                    </div>
                ) : null}
                {request.kind === 'web_host' && catalog.webMode === 'off' ? (
                    <Notice tone="info">Web access is off for agents. Approving turns on limited web access for this job only.</Notice>
                ) : null}

                {isAdmin ? (
                    <div className="grid gap-3 border-t pt-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                        {options.length > 1 ? (
                            <SelectField<CapabilityDuration>
                                label="How long"
                                value={duration}
                                options={options.map((value) => ({ value, label: DURATION_LABEL[value] }))}
                                onChange={(value) => setDuration(value || 'job')}
                            />
                        ) : null}
                        <TextField label="Note (optional)" value={note} maxLength={500} placeholder="Shown to the agent and kept in the history" onChange={setNote} className={options.length > 1 ? '' : 'sm:col-span-2'} />
                        <div className="flex flex-wrap gap-2 sm:col-span-2">
                            <LoadingButton loading={busy} disabled={anyBusy || blocked !== null} onClick={() => onDecide(true, options.includes(duration) ? duration : 'job', note.trim())}>
                                <ShieldCheckIcon /> Approve
                            </LoadingButton>
                            <ConfirmDialog
                                destructive
                                title="Deny this request?"
                                description="The agent is told it was refused and carries on without it."
                                confirmLabel="Deny"
                                onConfirm={() => onDecide(false, 'job', note.trim())}
                            >
                                <Button variant="outline" disabled={anyBusy} className="text-destructive hover:text-destructive">
                                    <XIcon /> Deny
                                </Button>
                            </ConfirmDialog>
                        </div>
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}

function expiryLabel(expiresAt: string | null): string {
    if (!expiresAt) return 'no expiry';
    const at = new Date(expiresAt);
    if (Number.isNaN(at.getTime())) return 'no expiry';
    return at.getTime() <= Date.now() ? 'expired' : `expires ${at.toLocaleString()}`;
}

function Grants({ grants }: { grants: Grant[] }) {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const revoke = useMutation(
        orpc.capabilities.revoke.mutationOptions({
            onSuccess: () => toast.success('Grant revoked'),
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'capabilities'),
        }),
    );
    if (!grants.length) return <EmptyState icon={<ShieldCheckIcon />} title="No active grants">Approved requests that are still in force are listed here.</EmptyState>;
    return (
        <div className="grid gap-2">
            {grants.map((grant) => (
                <div key={grant.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                    <KindIcon kind={grant.kind} />
                    <div className="min-w-0 flex-1 basis-56">
                        <div className="break-words text-sm font-medium">{subject(grant.kind, grant.payload)}</div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <Badge variant="outline">{KIND_LABEL[grant.kind]}</Badge>
                            {grant.jobId ? <Link to="/jobs/$jobId" params={{ jobId: grant.jobId }} className="underline underline-offset-4">{grantScopeLabel(grant.jobId)}</Link> : <span>{grantScopeLabel(null)}</span>}
                            <span>· {expiryLabel(grant.expiresAt)}</span>
                            <span>· granted by {deciderLabel(grant.grantedBy)}</span>
                        </div>
                    </div>
                    {isAdmin ? (
                        <ConfirmDialog
                            destructive
                            title="Revoke this grant?"
                            description="The agent loses it right away; a running job may stop or ask again."
                            confirmLabel="Revoke"
                            onConfirm={() => revoke.mutate({ id: grant.id })}
                        >
                            <Button variant="outline" size="sm" disabled={revoke.isPending} className="text-destructive hover:text-destructive">
                                Revoke
                            </Button>
                        </ConfirmDialog>
                    ) : null}
                </div>
            ))}
        </div>
    );
}

const WEB_MODE_TEXT: Record<Catalog['webMode'], string> = {
    off: 'Off: approving a web request turns on limited access for that job only',
    allowlist: 'Allow-list: only approved hosts',
    public: 'Public: the open web',
};

function CatalogPanel({ catalog }: { catalog: Catalog }) {
    const none = <span className="text-sm text-muted-foreground">None. An operator can add some.</span>;
    return (
        <Card>
            <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                    <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Requestable credentials (names only)</div>
                    <div className="flex flex-wrap gap-1.5">{catalog.secrets.length ? catalog.secrets.map((name) => <Badge key={name} variant="secondary" className="font-mono">{name}</Badge>) : none}</div>
                </div>
                <div className="grid gap-1.5">
                    <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">MCP servers</div>
                    <div className="flex flex-wrap gap-1.5">{catalog.tools.length ? catalog.tools.map((name) => <Badge key={name} variant="secondary" className="font-mono">{name}</Badge>) : none}</div>
                </div>
                <div className="grid gap-1.5">
                    <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Web access</div>
                    <p className="text-sm">{WEB_MODE_TEXT[catalog.webMode]}</p>
                </div>
                <div className="grid gap-1.5">
                    <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Approved automatically by rule</div>
                    <div className="flex flex-wrap gap-1.5">
                        {catalog.autoApprove.length ? catalog.autoApprove.map((kind) => <Badge key={kind} variant="outline">{KIND_LABEL[kind]}</Badge>) : <span className="text-sm text-muted-foreground">Nothing: every request waits for a person.</span>}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}

function Recent({ requests }: { requests: CapRequest[] }) {
    return (
        <details className="group rounded-lg border">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-medium">Recent decisions{requests.length ? ` (${requests.length})` : ''}</summary>
            <div className="grid gap-2 border-t p-3">
                {!requests.length ? <p className="px-1 text-sm text-muted-foreground">No decisions yet.</p> : requests.map((request) => (
                    <div key={request.id} className="grid gap-1 rounded-md border p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge tone={request.status === 'approved' ? 'ok' : 'err'}>{request.status === 'approved' ? 'Approved' : 'Denied'}</StatusBadge>
                            <span className="min-w-0 break-words font-medium">{headline(request.kind, request.payload)}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <Link to="/jobs/$jobId" params={{ jobId: request.jobId }} className="underline underline-offset-4">{request.jobTitle || request.jobId}</Link>
                            <span>· by {deciderLabel(request.decidedBy)}</span>
                            {request.status === 'approved' ? <span>· {durationLabel(request.duration)}</span> : null}
                            <span>· {relativeTime(request.decidedAt ?? request.createdAt)}</span>
                        </div>
                        {request.note.trim() ? <p className="text-xs italic text-muted-foreground">“{request.note}”</p> : null}
                    </div>
                ))}
            </div>
        </details>
    );
}
