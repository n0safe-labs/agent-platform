import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Field, LoadingButton, Notice, SelectField, StatusBadge, TextField, toast, type Tone } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { deliveryApi, type Changeset, type Preview, type ReadinessReport, type RepoStatus, type RollbackPlan, type SecurityFix } from './api';

const invalidate = (queryClient: ReturnType<typeof useQueryClient>) => queryClient.invalidateQueries({ queryKey: ['delivery'] });

const severityTone = (severity: SecurityFix['severity']): Tone => (severity === 'critical' || severity === 'high' ? 'err' : severity === 'medium' ? 'warn' : 'plain');
const verdictTone = (verdict: 'pass' | 'block' | 'pending'): Tone => (verdict === 'pass' ? 'ok' : verdict === 'block' ? 'err' : 'warn');
const healthTone = (health: Preview['health']): Tone => (health === 'healthy' ? 'ok' : health === 'unreachable' || health === 'unsafe' ? 'err' : 'plain');
const repoStatusTone = (status: RepoStatus): Tone => (status === 'published' ? 'ok' : status === 'failed' ? 'err' : status === 'blocked' ? 'warn' : 'plain');

export function SecurityFixes() {
    const queryClient = useQueryClient();
    const fixes = useQuery({ queryKey: ['delivery', 'security-fix'], queryFn: deliveryApi.securityFixes });
    const [repository, setRepository] = useState('');
    const [alertSource, setAlertSource] = useState<SecurityFix['alertSource']>('dependabot');
    const [alertNumber, setAlertNumber] = useState('');
    const create = useMutation({
        mutationFn: () => deliveryApi.createSecurityFix({ repository: repository.trim(), alertSource, alertNumber: Number(alertNumber) }),
        onSuccess: (result) => {
            toast.success(result.created ? 'Fix job started' : 'This alert already has a fix');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle>Security fix jobs</CardTitle>
                <CardDescription>One job per Dependabot or code-scanning alert, with the advisory and a verification checklist. Re-requesting an alert does not duplicate the job.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-4">
                    <TextField label="Repository" placeholder="owner/name" value={repository} onChange={setRepository} />
                    <SelectField label="Alert" value={alertSource} onChange={(value) => setAlertSource(value as SecurityFix['alertSource'])} options={[
                        { value: 'dependabot', label: 'Dependabot' },
                        { value: 'code_scanning', label: 'Code scanning' },
                        { value: 'secret_scanning', label: 'Secret scanning' },
                    ]} />
                    <TextField label="Alert number" placeholder="12" value={alertNumber} onChange={setAlertNumber} />
                    <div className="flex items-end">
                        <LoadingButton loading={create.isPending} disabled={!repository.trim() || !alertNumber} onClick={() => create.mutate()}>
                            Start fix
                        </LoadingButton>
                    </div>
                </div>
                {fixes.data?.fixes.length ? (
                    <ul className="divide-y rounded-md border">
                        {fixes.data.fixes.map((fix) => (
                            <li key={fix.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <StatusBadge tone={severityTone(fix.severity)}>{fix.severity}</StatusBadge>
                                        <span className="truncate font-medium">{fix.title}</span>
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                        {fix.repository} · {fix.alertSource} #{fix.alertNumber} · {fix.checklist.length} checks · {relativeTime(fix.createdAt)}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2">
                                    {fix.url ? <Button size="sm" variant="ghost" asChild><a href={fix.url} target="_blank" rel="noreferrer">Alert</a></Button> : null}
                                    {fix.jobId ? <Button size="sm" variant="outline" asChild><Link to="/jobs/$jobId" params={{ jobId: fix.jobId }}>Job</Link></Button> : null}
                                </div>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState title="No fix jobs yet">Pick an alert above; the server reads it from the code host.</EmptyState>
                )}
            </CardContent>
        </Card>
    );
}

export function ReleaseReadiness() {
    const queryClient = useQueryClient();
    const reports = useQuery({ queryKey: ['delivery', 'readiness'], queryFn: () => deliveryApi.readiness() });
    const [repository, setRepository] = useState('');
    const [pullRequest, setPullRequest] = useState('');
    const [suiteKey, setSuiteKey] = useState('');
    const [minApprovals, setMinApprovals] = useState('1');
    const [incidents, setIncidents] = useState('');
    const evaluate = useMutation({
        mutationFn: () =>
            deliveryApi.evaluateReadiness({
                repository: repository.trim(),
                pullRequest: pullRequest ? Number(pullRequest) : undefined,
                suiteKey: suiteKey.trim() || undefined,
                minApprovals: Number(minApprovals),
                incidents: incidents
                    .split(/[\n,]+/)
                    .map((line) => line.trim())
                    .filter(Boolean)
                    .map((title, index) => ({ id: `incident-${index + 1}`, title, severity: 'major' })),
            }),
        onSuccess: (result) => {
            if (result.report.verdict === 'pass') toast.success('Ready to release');
            else toast.error('Blocked: see the report');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle>Release readiness gate</CardTitle>
                <CardDescription>Eval scores, check runs, approvals, open incidents and the pull request's preview combine into one pass or block. Any block blocks.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-5">
                    <TextField label="Repository" placeholder="owner/name" value={repository} onChange={setRepository} />
                    <TextField label="Pull request" placeholder="7" value={pullRequest} onChange={setPullRequest} />
                    <TextField label="Eval suite" placeholder="smoke" value={suiteKey} onChange={setSuiteKey} />
                    <TextField label="Approvals needed" value={minApprovals} onChange={setMinApprovals} />
                    <div className="flex items-end">
                        <LoadingButton loading={evaluate.isPending} disabled={!repository.trim()} onClick={() => evaluate.mutate()}>
                            Evaluate
                        </LoadingButton>
                    </div>
                </div>
                <Field label="Open incidents" hint="Separate with commas; any open incident blocks.">
                    <Input value={incidents} onChange={(event) => setIncidents(event.target.value)} placeholder="Checkout errors after deploy, payments latency" />
                </Field>
                {reports.data?.reports.length ? (
                    reports.data.reports.map((report) => <ReadinessCard key={report.id} report={report} />)
                ) : (
                    <EmptyState title="No reports yet">Evaluate a release above.</EmptyState>
                )}
            </CardContent>
        </Card>
    );
}

function ReadinessCard({ report }: { report: ReadinessReport }) {
    return (
        <div className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <StatusBadge tone={verdictTone(report.verdict)}>{report.verdict}</StatusBadge>
                <span className="font-medium">{report.repository}</span>
                <span className="text-muted-foreground">{report.pullRequest ? `#${report.pullRequest}` : report.ref?.slice(0, 10) ?? 'no ref'}</span>
                <span className="ml-auto text-xs text-muted-foreground">{relativeTime(report.createdAt)}</span>
            </div>
            <ul className="space-y-1 text-sm">
                {report.checks.map((check) => (
                    <li key={check.id} className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={check.status === 'pass' ? 'ok' : check.status === 'block' ? 'err' : 'plain'}>{check.label}</StatusBadge>
                        <span className="text-muted-foreground">{check.detail}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function Previews() {
    const queryClient = useQueryClient();
    const previews = useQuery({ queryKey: ['delivery', 'preview'], queryFn: () => deliveryApi.previews() });
    const [repository, setRepository] = useState('');
    const [pullRequest, setPullRequest] = useState('');
    const [url, setUrl] = useState('');
    const attach = useMutation({
        mutationFn: () => deliveryApi.attachPreview({ repository: repository.trim(), pullRequest: Number(pullRequest), url: url.trim() || undefined, resolve: !url.trim() }),
        onSuccess: () => {
            toast.success('Preview attached as an environment for the job');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });
    const check = useMutation({ mutationFn: (id: string) => deliveryApi.checkPreview(id), onSuccess: () => void invalidate(queryClient), onError: (error: Error) => toast.error(error.message) });

    return (
        <Card>
            <CardHeader>
                <CardTitle>Pull request previews</CardTitle>
                <CardDescription>The preview URL is read from the pull request's latest deployment (or given here), registered as a preview environment the agent can test against, and probed for health.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-4">
                    <TextField label="Repository" placeholder="owner/name" value={repository} onChange={setRepository} />
                    <TextField label="Pull request" placeholder="7" value={pullRequest} onChange={setPullRequest} />
                    <TextField label="Preview URL" hint="Empty: resolve from deployments" value={url} onChange={setUrl} />
                    <div className="flex items-end">
                        <LoadingButton loading={attach.isPending} disabled={!repository.trim() || !pullRequest} onClick={() => attach.mutate()}>
                            Attach
                        </LoadingButton>
                    </div>
                </div>
                {previews.data?.previews.length ? (
                    <ul className="divide-y rounded-md border">
                        {previews.data.previews.map((preview) => (
                            <li key={preview.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <StatusBadge tone={healthTone(preview.health)}>{preview.health}</StatusBadge>
                                        <a className="truncate font-medium underline" href={preview.url} target="_blank" rel="noreferrer">{preview.url}</a>
                                    </div>
                                    <div className="text-xs text-muted-foreground">
                                        {preview.repository}#{preview.pullRequest} · {preview.healthDetail}
                                        {preview.jobId ? <> · <Link className="underline" to="/jobs/$jobId" params={{ jobId: preview.jobId }}>job</Link></> : null}
                                    </div>
                                </div>
                                <LoadingButton size="sm" variant="outline" loading={check.isPending} onClick={() => check.mutate(preview.id)}>
                                    Check
                                </LoadingButton>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState title="No previews attached">Attach one to a pull request above.</EmptyState>
                )}
            </CardContent>
        </Card>
    );
}

export function Rollbacks() {
    const queryClient = useQueryClient();
    const plans = useQuery({ queryKey: ['delivery', 'rollback'], queryFn: deliveryApi.rollbacks });
    const [repository, setRepository] = useState('');
    const [environment, setEnvironment] = useState('');
    const [fromVersion, setFromVersion] = useState('');
    const [toVersion, setToVersion] = useState('');
    const plan = useMutation({
        mutationFn: () => deliveryApi.planRollback({ repository: repository.trim(), environment: environment.trim() || undefined, fromVersion: fromVersion.trim() || undefined, toVersion: toVersion.trim() || undefined }),
        onSuccess: (result) => {
            toast.success(result.plan.jobId ? 'Rehearsal job started' : 'Plan saved (no environment, so no job)');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle>Rollback verification</CardTitle>
                <CardDescription>Deploy in an existing staging environment, roll back, then assert health and traffic. Without an environment this is a validated plan only; nothing is deployed.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-5">
                    <TextField label="Repository" placeholder="owner/name" value={repository} onChange={setRepository} />
                    <TextField label="Environment" hint="e.g. staging" value={environment} onChange={setEnvironment} />
                    <TextField label="From version" value={fromVersion} onChange={setFromVersion} />
                    <TextField label="To version" value={toVersion} onChange={setToVersion} />
                    <div className="flex items-end">
                        <LoadingButton loading={plan.isPending} disabled={!repository.trim()} onClick={() => plan.mutate()}>
                            Plan
                        </LoadingButton>
                    </div>
                </div>
                {plans.data?.plans.length ? plans.data.plans.map((item) => <RollbackCard key={item.id} plan={item} />) : <EmptyState title="No rollback plans yet">Plan a rehearsal above.</EmptyState>}
            </CardContent>
        </Card>
    );
}

function RollbackCard({ plan }: { plan: RollbackPlan }) {
    const queryClient = useQueryClient();
    const [name, setName] = useState('');
    const [status, setStatus] = useState<'pass' | 'fail' | 'skipped'>('pass');
    const report = useMutation({
        mutationFn: () => deliveryApi.reportRollback(plan.id, [...plan.assertions, { name: name.trim() || 'assertion', status, detail: '' }]),
        onSuccess: () => {
            toast.success('Report saved');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <div className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <StatusBadge tone={verdictTone(plan.verdict)}>{plan.verdict}</StatusBadge>
                <span className="font-medium">{plan.repository}</span>
                <span className="text-muted-foreground">{plan.environment ?? 'plan only'}</span>
                {plan.jobId ? <Button size="sm" variant="outline" asChild><Link to="/jobs/$jobId" params={{ jobId: plan.jobId }}>Job</Link></Button> : null}
                <span className="ml-auto text-xs text-muted-foreground">{relativeTime(plan.createdAt)}</span>
            </div>
            <ol className="space-y-1 text-sm">
                {plan.steps.map((step) => (
                    <li key={step.order}>
                        <span className="font-medium">{step.order}. {step.name}</span> <span className="text-muted-foreground">{step.detail}</span>
                        <div className="text-xs text-muted-foreground">Assert: {step.assertion}</div>
                    </li>
                ))}
            </ol>
            {plan.assertions.length ? (
                <ul className="text-xs">
                    {plan.assertions.map((assertion, index) => (
                        <li key={`${assertion.name}-${index}`}>
                            <StatusBadge tone={assertion.status === 'pass' ? 'ok' : 'err'}>{assertion.status}</StatusBadge> {assertion.name} {assertion.detail}
                        </li>
                    ))}
                </ul>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
                <TextField label="Assertion" placeholder="health after rollback" value={name} onChange={setName} />
                <SelectField label="Result" value={status} onChange={(value) => setStatus(value as 'pass' | 'fail' | 'skipped')} options={[{ value: 'pass', label: 'Pass' }, { value: 'fail', label: 'Fail' }, { value: 'skipped', label: 'Skipped' }]} />
                <LoadingButton size="sm" variant="outline" loading={report.isPending} onClick={() => report.mutate()}>
                    Record
                </LoadingButton>
            </div>
        </div>
    );
}

export function Changesets() {
    const queryClient = useQueryClient();
    const changesets = useQuery({ queryKey: ['delivery', 'changesets'], queryFn: deliveryApi.changesets });
    const [title, setTitle] = useState('');
    const [summary, setSummary] = useState('');
    const [rows, setRows] = useState('');
    const propose = useMutation({
        mutationFn: () => {
            const repositories = rows
                .split('\n')
                .map((line) => line.split('|').map((part) => part.trim()))
                .filter((parts) => parts[0])
                .map(([repository, instruction, dependsOn]) => ({ repository, instruction: instruction ?? 'Apply this change', dependsOn: (dependsOn ?? '').split(',').map((value) => value.trim()).filter(Boolean) }));
            return deliveryApi.proposeChangeset({ title: title.trim(), summary: summary.trim(), repositories });
        },
        onSuccess: () => {
            toast.success('Changeset proposed');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle>Multi-repository changesets</CardTitle>
                <CardDescription>One job proposes the edits; each repository publishes its own pull request in dependency order. A failure blocks only what depended on it and stays visible.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                    <TextField label="Title" value={title} onChange={setTitle} />
                    <TextField label="Summary" value={summary} onChange={setSummary} />
                </div>
                <Field label="Repositories" hint="One per line: owner/name | instruction | dependencies (comma separated)">
                    <Input value={rows} onChange={(event) => setRows(event.target.value)} placeholder="acme/api | Rename the field |&#10;acme/web | Use the new name | acme/api" />
                </Field>
                <LoadingButton loading={propose.isPending} disabled={!title.trim() || !summary.trim() || rows.split('\n').filter(Boolean).length < 2} onClick={() => propose.mutate()}>
                    Propose changeset
                </LoadingButton>
                {changesets.data?.changesets.length ? changesets.data.changesets.map((changeset) => <ChangesetCard key={changeset.id} changeset={changeset} />) : <EmptyState title="No changesets yet">Propose one above.</EmptyState>}
            </CardContent>
        </Card>
    );
}

function ChangesetCard({ changeset }: { changeset: Changeset }) {
    const queryClient = useQueryClient();
    const [repository, setRepository] = useState(changeset.repositories[0]?.repository ?? '');
    const [status, setStatus] = useState<'published' | 'failed' | 'skipped'>('published');
    const [pullRequestUrl, setPullRequestUrl] = useState('');
    const publish = useMutation({
        mutationFn: () => deliveryApi.publishChangeset({ id: changeset.id, repository, status, pullRequestUrl: pullRequestUrl.trim() || undefined }),
        onSuccess: () => {
            toast.success('Publication recorded');
            void invalidate(queryClient);
        },
        onError: (error: Error) => toast.error(error.message),
    });

    return (
        <div className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={changeset.state === 'published' ? 'default' : 'secondary'}>{changeset.state}</Badge>
                <span className="font-medium">{changeset.title}</span>
                {changeset.jobId ? <Button size="sm" variant="outline" asChild><Link to="/jobs/$jobId" params={{ jobId: changeset.jobId }}>Job</Link></Button> : null}
                <span className="ml-auto text-xs text-muted-foreground">{relativeTime(changeset.createdAt)}</span>
            </div>
            <ul className="space-y-1 text-sm">
                {changeset.repositories.map((entry) => (
                    <li key={entry.repository} className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={repoStatusTone(entry.status)}>{entry.status}</StatusBadge>
                        <span className="font-medium">{entry.order}. {entry.repository}</span>
                        {entry.dependsOn.length ? <span className="text-xs text-muted-foreground">after {entry.dependsOn.join(', ')}</span> : null}
                        {entry.pullRequestUrl ? <a className="text-xs underline" href={entry.pullRequestUrl} target="_blank" rel="noreferrer">pull request</a> : null}
                        {entry.error ? <span className="text-xs text-destructive">{entry.error}</span> : null}
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap items-end gap-2">
                <SelectField label="Repository" value={repository} onChange={setRepository} options={changeset.repositories.map((entry) => ({ value: entry.repository, label: entry.repository }))} />
                <SelectField label="Result" value={status} onChange={(value) => setStatus(value as 'published' | 'failed' | 'skipped')} options={[{ value: 'published', label: 'Published' }, { value: 'failed', label: 'Failed' }, { value: 'skipped', label: 'Skipped' }]} />
                <TextField label="Pull request URL" value={pullRequestUrl} onChange={setPullRequestUrl} />
                <LoadingButton size="sm" variant="outline" loading={publish.isPending} onClick={() => publish.mutate()}>
                    Record
                </LoadingButton>
            </div>
        </div>
    );
}

export const DeliveryNotice = () => <Notice tone="info" title="Nothing here deploys on its own">Every action starts an ordinary agent job or records what was observed.</Notice>;
