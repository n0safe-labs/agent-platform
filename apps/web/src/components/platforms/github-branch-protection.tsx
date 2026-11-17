import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShieldCheckIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { DataSourceBadge } from '@/components/app/data-source';
import { Field, Notice, SelectField } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

const names = (values: string[] | undefined): string => (values?.length ? values.join(', ') : '—');

/** Read-only branch protection summary: required checks and reviews, who may push, what the rule forbids. */
export function GithubBranchProtection({ status }: { status: HostStatus }) {
    const [repository, setRepository] = useState(status.repositories[0]?.fullName ?? '');
    const [branch, setBranch] = useState(status.repositories[0]?.defaultBranch ?? '');
    const query = useQuery({
        ...orpc.codeHost.branchProtection.queryOptions({ input: { platform: 'github', repositoryFullName: repository, ...(branch.trim() ? { branch: branch.trim() } : {}) } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    if (!status.repositories.length) return null;
    const rule = query.data;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheckIcon className="size-4" />Branch protection{!query.isLoading ? <DataSourceBadge source={query.data ? 'measured' : 'unreported'} detail="Read from GitHub's classic branch protection endpoint for one branch." /> : null}</CardTitle>
                <CardDescription>Classic branch protection rules only. GitHub rulesets (the newer rules API) are not read here, so a branch protected only by a ruleset can show as unprotected. Read-only: change the rule on GitHub itself.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-48 flex-1">
                        <SelectField
                            label="Repository"
                            value={repository}
                            options={status.repositories.map((entry) => ({ value: entry.fullName, label: entry.fullName }))}
                            onChange={(value) => {
                                const next = String(value);
                                setRepository(next);
                                setBranch(status.repositories.find((entry) => entry.fullName === next)?.defaultBranch ?? '');
                            }}
                        />
                    </div>
                    <Field label="Branch" htmlFor="gh-protection-branch">
                        <Input id="gh-protection-branch" value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="main" />
                    </Field>
                </div>
                {query.isLoading ? <p className="text-sm text-muted-foreground">Reading the rule…</p> : query.isError ? (
                    <Notice tone="warn" title="Could not read the branch protection">{query.error.message}</Notice>
                ) : rule ? (
                    <dl className="grid gap-x-3 gap-y-1.5 break-words text-sm sm:grid-cols-[10rem_1fr]">
                        <dt className="text-muted-foreground">Protected</dt>
                        <dd><Badge variant={rule.protected ? 'default' : 'secondary'} className="font-normal">{rule.protected ? 'yes' : 'no'}</Badge></dd>
                        <dt className="text-muted-foreground">Required checks</dt>
                        <dd>{rule.requiredChecks.contexts.length ? `${rule.requiredChecks.contexts.join(', ')}${rule.requiredChecks.strict ? ' (up to date required)' : ''}` : 'none'}</dd>
                        <dt className="text-muted-foreground">Required reviews</dt>
                        <dd>
                            {rule.requiredReviews
                                ? [
                                      `${rule.requiredReviews.count} approval${rule.requiredReviews.count === 1 ? '' : 's'}`,
                                      rule.requiredReviews.dismissStale ? 'stale approvals dismissed' : null,
                                      rule.requiredReviews.requireCodeOwners ? 'code owners' : null,
                                      rule.requiredReviews.requireLastPushApproval ? 'last push approval' : null,
                                  ]
                                      .filter(Boolean)
                                      .join(' · ')
                                : 'none'}
                        </dd>
                        <dt className="text-muted-foreground">Admins enforced</dt>
                        <dd>{rule.enforceAdmins ? 'yes' : 'no'}</dd>
                        <dt className="text-muted-foreground">Push restrictions</dt>
                        <dd>{rule.restrictions ? [rule.restrictions.users.length ? `users: ${names(rule.restrictions.users)}` : null, rule.restrictions.teams.length ? `teams: ${names(rule.restrictions.teams)}` : null, rule.restrictions.apps.length ? `apps: ${names(rule.restrictions.apps)}` : null].filter(Boolean).join(' · ') || 'nobody listed' : 'none'}</dd>
                        <dt className="text-muted-foreground">Force pushes</dt>
                        <dd>{rule.allowForcePushes === null ? 'not reported' : rule.allowForcePushes ? 'allowed' : 'blocked'}</dd>
                        <dt className="text-muted-foreground">Linear history</dt>
                        <dd>{rule.requiredLinearHistory === null ? 'not reported' : rule.requiredLinearHistory ? 'required' : 'not required'}</dd>
                    </dl>
                ) : <p className="text-sm text-muted-foreground">This platform does not expose branch protection.</p>}
                <p className="text-xs text-muted-foreground">Only the classic rule for this branch is read. Rulesets, organization-level rules and repository rules that GitHub applies through the newer rules API are not shown.</p>
                {rule?.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
            </CardContent>
        </Card>
    );
}
