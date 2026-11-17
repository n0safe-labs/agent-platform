import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UsersIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { DataSourceBadge } from '@/components/app/data-source';
import { Field, Notice, SelectField } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

/** Merge-request approval rules and current approvals on GitLab. Read-only. */
export function GitlabApprovalRules({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [number, setNumber] = useState('');
    const mr = Number(number);
    const ready = Boolean(scope) && Number.isInteger(mr) && mr > 0;
    const query = useQuery({
        ...orpc.codeHost.pullRequestApprovalRules.queryOptions({ input: { platform: 'gitlab', repositoryFullName: scope, number: mr } }),
        enabled: ready,
        staleTime: 30_000,
        retry: false,
    });
    if (!status.scopes.length) return null;
    const summary = query.data;
    const unsupported = Boolean(summary && summary.rules.length === 0 && summary.notes.some((note) => /does not expose approval|^Approvals:|^Approval rules:/i.test(note)));
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><UsersIcon className="size-4" />Approval rules{summary ? <DataSourceBadge source={unsupported ? 'unreported' : 'measured'} detail={unsupported ? 'This GitLab instance did not report approval state. That is not zero approvals.' : 'Read from the GitLab merge-request approvals endpoints.'} /> : null}</CardTitle>
                <CardDescription>Who has to approve a merge request, who has, and how many approvals are still missing. Approval endpoints are optional on GitLab: a self-managed instance may not expose them at all.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                        <SelectField label="Project" value={scope} options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))} onChange={(value) => setScope(String(value))} />
                    </div>
                    <Field label="Merge request" htmlFor="gl-approval-mr">
                        <Input id="gl-approval-mr" className="w-28" inputMode="numeric" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="12" />
                    </Field>
                </div>
                {query.isLoading ? <p className="text-sm text-muted-foreground">Reading the rules…</p> : query.isError ? (
                    <Notice tone="warn" title="Could not read the approval rules">{query.error.message}</Notice>
                ) : summary && unsupported ? (
                    <Notice tone="warn" title="This GitLab instance does not expose approval state">
                        Approval state for this merge request was not reported, so the number of approvals is unknown. This is not zero approvals.
                    </Notice>
                ) : summary ? (
                    <div className="grid gap-2">
                        <div className="flex flex-wrap items-center gap-2 break-words text-sm">
                            <Badge variant={summary.approvalsLeft === 0 ? 'default' : 'secondary'} className="font-normal">{summary.approvalsLeft === 0 ? 'approved' : `${summary.approvalsLeft} left`}</Badge>
                            <span className="text-xs text-muted-foreground">{summary.approvedBy.length} of {summary.approvalsRequired} required approval{summary.approvalsRequired === 1 ? '' : 's'}</span>
                            {summary.approvedBy.length ? <span className="text-xs text-muted-foreground">by {summary.approvedBy.join(', ')}</span> : null}
                        </div>
                        {summary.rules.length ? (
                            <ul className="grid gap-1">
                                {summary.rules.map((rule) => (
                                    <li key={`${rule.id ?? rule.name}`} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                        <span className="min-w-0 flex-1 truncate">{rule.name}</span>
                                        <Badge variant="outline" className="font-normal">{rule.approvedBy.length}/{rule.approvalsRequired}</Badge>
                                        {rule.remaining ? <span className="text-xs text-muted-foreground">{rule.remaining} left</span> : <Badge variant="secondary" className="font-normal">done</Badge>}
                                        {rule.eligible.length ? <span className="text-xs text-muted-foreground">from {rule.eligible.slice(0, 4).join(', ')}{rule.eligible.length > 4 ? '…' : ''}</span> : null}
                                    </li>
                                ))}
                            </ul>
                        ) : <p className="text-sm text-muted-foreground">No approval rule on this merge request.</p>}
                    </div>
                ) : ready && !query.isLoading ? <p className="text-sm text-muted-foreground">This merge request was not found.</p> : null}
                {summary?.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
            </CardContent>
        </Card>
    );
}
