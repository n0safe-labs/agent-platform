import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitBranchIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { ConfirmDialog, LoadingButton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { client, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';

interface WorkflowStep {
    id: string;
    kind: string;
    status: string;
}

interface WorkflowRun {
    id: string;
    runScope: string;
    status: string;
    workflow: { key: string; name: string; scope: string; version: number };
    steps: Record<string, WorkflowStep>;
    updatedAt: string;
}

interface WaitingStep {
    run: WorkflowRun;
    step: WorkflowStep;
}

const AGE_OPTIONS = [
    { value: 'any', label: 'Any age' },
    { value: '15m', label: 'Older than 15 minutes' },
    { value: '1h', label: 'Older than 1 hour' },
    { value: '4h', label: 'Older than 4 hours' },
    { value: '1d', label: 'Older than 1 day' },
];

const AGE_MINUTES: Record<string, number> = { any: 0, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 };

const stepKey = (item: WaitingStep) => `${item.run.id}:${item.step.id}`;

/** Workflow steps waiting for a person, grouped by run with bulk decisions. */
export function WorkflowApprovals() {
    const { isMember } = useAuth();
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [scope, setScope] = useState('all');
    const [minAge, setMinAge] = useState('any');
    const [bulkRunning, setBulkRunning] = useState(false);
    const [bulkResult, setBulkResult] = useState<{ approved: number; rejected: number; failed: number } | null>(null);

    const runs = useQuery({ ...orpc.workflowRuns.list.queryOptions({ input: {} }), enabled: isMember, refetchInterval: 10_000 });
    const decide = useMutation(
        orpc.workflowRuns.decide.mutationOptions({
            onSuccess: (_run, variables) => {
                setSelected((current) => {
                    const key = `${variables.runId}:${variables.stepId}`;
                    if (!current.has(key)) return current;
                    const next = new Set(current);
                    next.delete(key);
                    return next;
                });
                toast.success('Workflow decision recorded');
                void queryClient.invalidateQueries({ queryKey: orpc.workflowRuns.list.queryKey({ input: {} }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const waiting = ((runs.data?.runs ?? []) as unknown as WorkflowRun[]).filter((run) => run.status === 'waiting-approval');
    const pending: WaitingStep[] = waiting.flatMap((run) =>
        Object.values(run.steps ?? {})
            .filter((step) => step.status === 'awaiting-approval')
            .map((step) => ({ run, step })),
    );

    if (!pending.length) return null;

    const scopes = [...new Set(pending.map(({ run }) => run.workflow.scope))].sort();
    const cutoff = AGE_MINUTES[minAge] ?? 0;
    const shown = pending.filter(({ run }) => {
        if (scope !== 'all' && run.workflow.scope !== scope) return false;
        if (!cutoff) return true;
        return Date.now() - Date.parse(run.updatedAt) >= cutoff * 60_000;
    });

    const chosen = shown.filter((item) => selected.has(stepKey(item)));
    const allShown = shown.length > 0 && chosen.length === shown.length;
    const someShown = chosen.length > 0 && !allShown;

    const toggle = (key: string) => {
        setSelected((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const decideSelected = async (decision: 'approve' | 'reject') => {
        if (bulkRunning || !chosen.length) return;
        setBulkRunning(true);
        const result = { approved: 0, rejected: 0, failed: 0 };
        for (const { run, step } of chosen) {
            try {
                await client.workflowRuns.decide({
                    runScope: run.runScope,
                    runId: run.id,
                    stepId: step.id,
                    decision,
                    ...(decision === 'reject' ? { comment: 'Rejected in the inbox' } : {}),
                });
                if (decision === 'approve') result.approved += 1;
                else result.rejected += 1;
                setSelected((current) => {
                    const key = `${run.id}:${step.id}`;
                    if (!current.has(key)) return current;
                    const next = new Set(current);
                    next.delete(key);
                    return next;
                });
            } catch {
                result.failed += 1;
            }
        }
        setBulkResult(result);
        if (result.failed) toast.warning(`${result.approved} approved, ${result.rejected} rejected, ${result.failed} failed`);
        else toast.success(`${result.approved} approved, ${result.rejected} rejected`);
        await queryClient.invalidateQueries({ queryKey: orpc.workflowRuns.list.queryKey({ input: {} }) });
        setBulkRunning(false);
    };

    const groups = shown.reduce<Array<{ run: WorkflowRun; steps: WorkflowStep[] }>>((list, { run, step }) => {
        const group = list.find((entry) => entry.run.id === run.id);
        if (group) group.steps.push(step);
        else list.push({ run, steps: [step] });
        return list;
    }, []);

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><GitBranchIcon className="size-4" aria-hidden="true" />Workflow approvals</CardTitle>
                <CardDescription>Steps that cannot continue until someone approves them.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <label className="flex h-9 items-center gap-2 text-sm">
                        <Checkbox
                            checked={allShown ? true : someShown ? 'indeterminate' : false}
                            disabled={bulkRunning || !shown.length}
                            onCheckedChange={(next) =>
                                setSelected((current) => {
                                    const union = new Set(current);
                                    for (const item of shown) {
                                        if (next === true) union.add(stepKey(item));
                                        else union.delete(stepKey(item));
                                    }
                                    return union;
                                })
                            }
                            aria-label="Select all shown waiting steps"
                        />
                        Select all shown
                    </label>
                    <SelectField small className="w-48" label="Scope" value={scope} options={[{ value: 'all', label: 'All scopes' }, ...scopes.map((value) => ({ value, label: value }))]} onChange={(value) => setScope(value || 'all')} />
                    <SelectField small className="w-56" label="Minimum age" value={minAge} options={AGE_OPTIONS} onChange={(value) => setMinAge(value || 'any')} />
                    <span className="pb-2 text-xs text-muted-foreground">{shown.length} of {pending.length} waiting</span>
                </div>

                {bulkResult ? (
                    <Notice tone={bulkResult.failed ? 'warn' : 'ok'} title="Bulk decision finished">
                        {bulkResult.approved} approved · {bulkResult.rejected} rejected{bulkResult.failed ? ` · ${bulkResult.failed} failed` : ''}
                    </Notice>
                ) : null}

                {chosen.length ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                        <span className="text-sm font-medium">{chosen.length} selected</span>
                        {bulkRunning ? <StatusBadge tone="info" pulse>Deciding…</StatusBadge> : null}
                        <div className="ml-auto flex flex-wrap gap-2">
                            <ConfirmDialog
                                title={`Approve ${chosen.length} waiting step${chosen.length === 1 ? '' : 's'}?`}
                                description="Each selected step is approved one after another. Steps that fail stay waiting."
                                confirmLabel="Approve selected"
                                onConfirm={() => void decideSelected('approve')}
                            >
                                <Button size="sm" disabled={bulkRunning}><ShieldCheckIcon /> Approve selected</Button>
                            </ConfirmDialog>
                            <ConfirmDialog
                                destructive
                                title={`Reject ${chosen.length} waiting step${chosen.length === 1 ? '' : 's'}?`}
                                description="Each selected step is rejected one after another and the workflow is told it was refused."
                                confirmLabel="Reject selected"
                                onConfirm={() => void decideSelected('reject')}
                            >
                                <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={bulkRunning}><XIcon /> Reject selected</Button>
                            </ConfirmDialog>
                            <Button size="sm" variant="ghost" disabled={bulkRunning} onClick={() => setSelected(new Set())}>Clear</Button>
                        </div>
                    </div>
                ) : null}

                {!shown.length ? (
                    <Notice tone="info" title="No waiting steps match these filters">Widen the scope or lower the minimum age to see them.</Notice>
                ) : (
                    <div className="grid gap-3">
                        {groups.map(({ run, steps }) => {
                            const name = run.workflow.name || run.workflow.key;
                            return (
                                <div key={run.id} className="overflow-hidden rounded-md border">
                                    <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 p-3">
                                        <div className="min-w-0 flex-1">
                                            <p className="font-medium">{name}</p>
                                            <p className="truncate text-xs text-muted-foreground">
                                                <Link to="/workflow-runs" className="underline underline-offset-4">Run {run.id.slice(0, 16)}</Link> · {run.workflow.scope} · document v{run.workflow.version} · <span title={run.updatedAt}>{relativeTime(run.updatedAt)}</span>
                                            </p>
                                        </div>
                                        <StatusBadge tone="warn">{steps.length} waiting step{steps.length === 1 ? '' : 's'}</StatusBadge>
                                    </div>
                                    <div className="grid gap-2 p-2">
                                        {steps.map((step) => {
                                            const item: WaitingStep = { run, step };
                                            const key = stepKey(item);
                                            return (
                                                <div key={key} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                                                    <Checkbox
                                                        checked={selected.has(key)}
                                                        disabled={bulkRunning || decide.isPending}
                                                        onCheckedChange={() => toggle(key)}
                                                        aria-label={`Select step ${step.id}`}
                                                    />
                                                    <div className="min-w-0 flex-1">
                                                        <p className="font-medium">{step.id}</p>
                                                        <p className="truncate text-xs text-muted-foreground">{step.kind} · waiting {relativeTime(run.updatedAt)}</p>
                                                    </div>
                                                    <StatusBadge tone="warn">Waiting</StatusBadge>
                                                    <LoadingButton size="sm" loading={decide.isPending} disabled={bulkRunning} onClick={() => decide.mutate({ runScope: run.runScope, runId: run.id, stepId: step.id, decision: 'approve' })}>Approve</LoadingButton>
                                                    <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={decide.isPending || bulkRunning} onClick={() => decide.mutate({ runScope: run.runScope, runId: run.id, stepId: step.id, decision: 'reject', comment: 'Rejected in the inbox' })}>Reject</Button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
