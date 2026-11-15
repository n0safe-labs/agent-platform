import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import type { ReactNode } from 'react';
import { CableIcon, CpuIcon, GaugeIcon, GlobeIcon, KeyRoundIcon, ShieldAlertIcon, ShieldCheckIcon, ZapIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent } from '@n0safe-labs/ui/components/shadcn/card';
import { ConfirmDialog, EmptyState, Notice, PageHeader, toast } from '@/components/app/kit';
import { ActionCenter } from '@/components/approvals/action-center';
import { WorkflowApprovals } from '@/components/approvals/workflow-approvals';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { KIND_LABEL, deciderLabel, grantScopeLabel, subject } from '@/lib/capabilities';
import type { CapabilityKind } from '@/lib/capabilities';

export const Route = createFileRoute('/requests')({
    head: () => ({ meta: [{ title: 'Requests · Agent Platform' }] }),
    component: RequestsPage,
});

type Overview = InferContractRouterOutputs<AppContract>['capabilities']['overview'];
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
    const { isMember } = useAuth();
    const overview = useQuery({ ...orpc.capabilities.overview.queryOptions({ input: {} }), enabled: isMember, refetchInterval: 10_000 });

    return (
        <div className="grid gap-8">
            <PageHeader
                title="Agent requests"
                description="What agents asked for beyond what they were given: web access, more budget, credentials, tools, a bigger worker, a person's approval before a risky action, or an environment to test against. The queue starts with capability requests; switch its type filter to see everything else."
            />
            <WorkflowApprovals />
            <ActionCenter defaultType="capability" />
            {overview.isError ? <Notice tone="err" title="Could not load grants">{overview.error.message}</Notice> : null}
            <section className="grid gap-3">
                <h2 className="text-lg font-semibold tracking-tight">Active grants</h2>
                <Grants grants={overview.data?.grants ?? []} loading={overview.isLoading} />
            </section>
            <section className="grid gap-3">
                <h2 className="text-lg font-semibold tracking-tight">What agents may ask for</h2>
                <CatalogPanel catalog={overview.data?.catalog} />
            </section>
        </div>
    );
}

function expiryLabel(expiresAt: string | null): string {
    if (!expiresAt) return 'no expiry';
    const at = new Date(expiresAt);
    if (Number.isNaN(at.getTime())) return 'no expiry';
    return at.getTime() <= Date.now() ? 'expired' : `expires ${at.toLocaleString()}`;
}

function Grants({ grants, loading }: { grants: Grant[]; loading: boolean }) {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const revoke = useMutation(
        orpc.capabilities.revoke.mutationOptions({
            onSuccess: () => toast.success('Grant revoked'),
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'capabilities'),
        }),
    );
    if (loading) return <p className="text-sm text-muted-foreground">Loading…</p>;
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

function CatalogPanel({ catalog }: { catalog: Catalog | undefined }) {
    const none = <span className="text-sm text-muted-foreground">None. An operator can add some.</span>;
    if (!catalog) return null;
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
