import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { InboxIcon, ShieldCheckIcon } from 'lucide-react';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@n0safe-labs/ui/components/shadcn/tooltip';
import { ConfirmDialog, EmptyState, ListSkeleton, LoadingButton, Notice, PageHeader, StatusBadge, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';

export const Route = createFileRoute('/approvals')({
    head: () => ({ meta: [{ title: 'Approvals · Agent Platform' }] }),
    component: ApprovalsPage,
});

type AccessRequest = InferContractRouterOutputs<AppContract>['projects']['listAccessRequests']['requests'][number];

function ApprovalsPage() {
    const pending = useQuery({ ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'pending' } }), refetchInterval: 15_000 });
    const decided = useQuery(orpc.projects.listAccessRequests.queryOptions({ input: { status: 'decided' } }));
    const count = pending.data?.requests.length ?? 0;

    return (
        <div>
            <PageHeader
                title="Repository access"
                description="Repositories an agent asked for and why. Nothing is granted until an administrator decides, and the agent can never use a repository that is not granted."
            />
            <Tabs defaultValue="pending">
                <TabsList>
                    <TabsTrigger value="pending">Pending{count ? ` (${count})` : ''}</TabsTrigger>
                    <TabsTrigger value="history">History</TabsTrigger>
                </TabsList>
                <TabsContent value="pending" className="mt-4">
                    <Pending query={pending} />
                </TabsContent>
                <TabsContent value="history" className="mt-4">
                    <History query={decided} />
                </TabsContent>
            </Tabs>
        </div>
    );
}

type RequestsQuery = ReturnType<typeof useQuery<InferContractRouterOutputs<AppContract>['projects']['listAccessRequests']>>;

function Pending({ query }: { query: RequestsQuery }) {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const decide = useMutation(
        orpc.projects.decideAccessRequest.mutationOptions({
            onSuccess: (_, v) => toast.success(!v.approve ? 'Request denied' : v.remember ? 'Approved for the project' : 'Approved for this job'),
            // 409: another administrator was faster; the refetch below shows the real state.
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'projects', 'agentJobs'),
        }),
    );

    const groups = useMemo(() => {
        const byJob = new Map<string, AccessRequest[]>();
        for (const request of query.data?.requests ?? []) byJob.set(request.jobId, [...(byJob.get(request.jobId) ?? []), request]);
        return [...byJob.entries()];
    }, [query.data]);

    if (query.isLoading) return <ListSkeleton rows={3} />;
    if (query.isError) return <Notice tone="err" title="Could not load approvals">{query.error.message}</Notice>;
    if (!groups.length) return <EmptyState icon={<InboxIcon />} title="Nothing waiting for approval">When an agent asks for a repository it was not given, the request appears here.</EmptyState>;

    return (
        <div className="grid gap-4">
            {!isAdmin ? <Notice tone="info">Only administrators can decide. You can see what is waiting.</Notice> : null}
            {groups.map(([jobId, requests]) => (
                <Card key={jobId}>
                    <CardHeader>
                        <CardTitle className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            Job
                            <Link to="/jobs/$jobId" params={{ jobId }} className="font-mono text-xs underline underline-offset-4">{jobId}</Link>
                            {requests.length > 1 ? <span className="text-muted-foreground">asks for {requests.length} repositories; the job resumes once all are decided</span> : null}
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="grid gap-4 divide-y [&>*:not(:first-child)]:pt-4">
                        {requests.map((request) => {
                            const busy = decide.isPending && decide.variables?.id === request.id;
                            return (
                                <div key={request.id} className="grid gap-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="break-all font-mono text-sm font-medium">{request.repository}</span>
                                        <Badge variant="outline">{request.codePlugin}</Badge>
                                        {request.access === 'write' ? <StatusBadge tone="warn">Write</StatusBadge> : <StatusBadge tone="info">Read</StatusBadge>}
                                    </div>
                                    {request.access === 'write' ? (
                                        <p className="text-xs text-warning">Can change this repository; its changes become their own draft PR/MR.</p>
                                    ) : null}
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                        <span>From project</span>
                                        <Badge variant="secondary">{request.sourcePlugin}</Badge>
                                        <span className="break-all font-mono">{request.sourceScope}</span>
                                        <span>· {relativeTime(request.createdAt)}</span>
                                    </div>
                                    <blockquote className="border-l-2 pl-3 text-sm italic text-muted-foreground">{request.reason?.trim() ? `“${request.reason}”` : 'No reason given'}</blockquote>
                                    {isAdmin ? (
                                        <div className="flex flex-wrap gap-2">
                                            <LoadingButton loading={busy} disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, remember: false })}>
                                                <ShieldCheckIcon /> Approve for this job
                                            </LoadingButton>
                                            <Tooltip>
                                                <TooltipTrigger asChild>
                                                    <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, remember: true })}>
                                                        Approve for the project
                                                    </Button>
                                                </TooltipTrigger>
                                                <TooltipContent>Also adds it to the project's repositories</TooltipContent>
                                            </Tooltip>
                                            <ConfirmDialog
                                                destructive
                                                title={`Deny access to ${request.repository}?`}
                                                description="The agent will not be able to use this repository."
                                                confirmLabel="Deny"
                                                onConfirm={() => decide.mutate({ id: request.id, approve: false, remember: false })}
                                            >
                                                <Button variant="outline" disabled={decide.isPending} className="text-destructive hover:text-destructive">Deny</Button>
                                            </ConfirmDialog>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </CardContent>
                </Card>
            ))}
        </div>
    );
}

function History({ query }: { query: RequestsQuery }) {
    if (query.isLoading) return <ListSkeleton rows={4} />;
    if (query.isError) return <Notice tone="err" title="Could not load history">{query.error.message}</Notice>;
    const list = [...(query.data?.requests ?? [])].sort((a, b) => String(b.decidedAt ?? '').localeCompare(String(a.decidedAt ?? '')));
    if (!list.length) return <EmptyState icon={<InboxIcon />} title="No decisions yet">Approved and denied requests are kept here.</EmptyState>;

    return (
        <div className="overflow-x-auto rounded-lg border">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Repository</TableHead>
                        <TableHead>Access</TableHead>
                        <TableHead>Project</TableHead>
                        <TableHead>Job</TableHead>
                        <TableHead>Decision</TableHead>
                        <TableHead>By</TableHead>
                        <TableHead>When</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {list.map((request) => (
                        <TableRow key={request.id}>
                            <TableCell className="font-mono text-xs">{request.repository} <Badge variant="outline" className="ml-1">{request.codePlugin}</Badge></TableCell>
                            <TableCell>{request.access === 'write' ? <StatusBadge tone="warn">Write</StatusBadge> : <StatusBadge tone="info">Read</StatusBadge>}</TableCell>
                            <TableCell className="text-xs"><Badge variant="secondary">{request.sourcePlugin}</Badge> <span className="font-mono">{request.sourceScope}</span></TableCell>
                            <TableCell><Link to="/jobs/$jobId" params={{ jobId: request.jobId }} className="font-mono text-xs underline underline-offset-4">{request.jobId.slice(0, 8)}</Link></TableCell>
                            <TableCell>
                                {request.status === 'denied' ? <StatusBadge tone="err">Denied</StatusBadge> : <StatusBadge tone="ok">{request.remember ? 'Approved for project' : 'Approved'}</StatusBadge>}
                            </TableCell>
                            <TableCell>{request.decidedBy ?? '—'}</TableCell>
                            <TableCell className="whitespace-nowrap text-muted-foreground">{request.decidedAt ? relativeTime(request.decidedAt) : '—'}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}
