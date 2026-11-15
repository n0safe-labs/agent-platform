import { useEffect, useState } from 'react';
import { ActivityIcon, ListChecksIcon, TimerIcon, Undo2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Field, SelectField, SwitchField } from '@/components/app/kit';
import {
    checklistMarkdown,
    isFailed,
    releaseRunbook,
    rollbackChecklist,
    simulateRollout,
    type Changelog,
    type IncidentCluster,
    type ReleaseTrain,
} from '@/lib/releases';
import { CopyTextButton, DownloadTextButton, filePart, ReleaseSection, RiskBadge } from './shared';

type Environment = 'dev' | 'staging' | 'production';

export function PlansSection({ train, changelog, incidents }: { train: ReleaseTrain | null; changelog: Changelog; incidents: IncidentCluster[] }) {
    const [users, setUsers] = useState(1000);
    const [environment, setEnvironment] = useState<Environment>('staging');
    const [migrations, setMigrations] = useState(false);
    const [featureFlags, setFeatureFlags] = useState(true);
    const [canary, setCanary] = useState(true);
    const [checked, setChecked] = useState<Record<string, boolean>>({});

    // A tick belongs to one train's runbook; switching trains starts a clean checklist.
    useEffect(() => setChecked({}), [train?.key]);

    const failingJobs = train?.jobs.filter((job) => isFailed(job.state)).length ?? incidents.reduce((sum, incident) => sum + incident.count, 0);
    const timedOutJobs = train?.jobs.filter((job) => job.state === 'TIMED_OUT').length ?? 0;
    const plan = simulateRollout({
        version: train?.label ?? 'unversioned',
        users,
        signals: {
            failingJobs,
            timedOutJobs,
            securityEntries: changelog.counts.security,
            breakingChanges: changelog.breaking.length,
            changedRepositories: 1,
            hasMigrations: migrations,
        },
    });
    const rollback = rollbackChecklist({ environment, hasMigrations: migrations, featureFlags, canary });
    const runbook = releaseRunbook(train, plan);
    const title = `Release ${train?.label ?? 'unversioned'} · ${train?.repository ?? 'no repository'}`;
    const runbookMarkdown = checklistMarkdown(title, runbook, checked);
    const rollbackMarkdown = checklistMarkdown(`Rollback · ${title}`, rollback, {});

    const toggle = (id: string, on: boolean) => setChecked((current) => ({ ...current, [id]: on }));

    return (
        <>
            <ReleaseSection
                id="release-canary"
                title="Canary and rollout plan"
                description="A simulation from the train’s risk signals: percentages, soak times and stop conditions. It does not change traffic or deploy anything."
                action={<RiskBadge level={plan.risk.level} />}
            >
                {!train ? (
                    <EmptyState icon={<ActivityIcon />} title="No train selected">Choose a release train to simulate a rollout.</EmptyState>
                ) : (
                    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">{train.label} · {train.repository}</CardTitle>
                                <CardDescription>Risk score {plan.risk.score} · approval {plan.approvalRequired ? 'required' : 'not required by this simulation'}</CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-4">
                                <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                                    {plan.risk.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                                </ul>
                                <div className="grid gap-2">
                                    {plan.steps.map((step) => (
                                        <div key={step.percent} className="grid gap-1 rounded-md border p-2.5 sm:grid-cols-[120px_1fr_140px] sm:items-center">
                                            <div className="flex items-center gap-2">
                                                <Badge variant={step.percent === 100 ? 'default' : 'secondary'}>{step.percent}%</Badge>
                                                <span className="text-sm">{step.audience}</span>
                                            </div>
                                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                                <TimerIcon className="size-3.5" aria-hidden="true" />
                                                soak {step.soakMinutes} min · about {step.exposedUsers.toLocaleString()} people
                                            </div>
                                            <div className="text-xs text-muted-foreground sm:text-right">{step.percent === 100 ? 'Final step' : `Halt checks after ${step.soakMinutes} min`}</div>
                                        </div>
                                    ))}
                                </div>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div>
                                        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stop conditions</h4>
                                        <ul className="list-disc space-y-0.5 pl-5 text-xs">{plan.haltCriteria.map((criterion) => <li key={criterion}>{criterion}</li>)}</ul>
                                    </div>
                                    <div>
                                        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Rollback triggers</h4>
                                        <ul className="list-disc space-y-0.5 pl-5 text-xs">{plan.rollbackTriggers.map((trigger) => <li key={trigger}>{trigger}</li>)}</ul>
                                    </div>
                                </div>
                                <p className="text-xs text-muted-foreground">{plan.note}</p>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-base">Simulation inputs</CardTitle>
                                <CardDescription>Change these to see a different plan. Nothing is saved.</CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-3">
                                <Field label="Audience size" hint="Used to estimate how many people each canary step reaches.">
                                    <Input type="number" min={0} step={100} value={users} onChange={(event) => setUsers(Math.max(0, Number(event.target.value) || 0))} />
                                </Field>
                                <SwitchField checked={migrations} onChange={setMigrations} label="Includes a database migration" hint="Adds risk and a data section to the rollback checklist." />
                                <SwitchField checked={featureFlags} onChange={setFeatureFlags} label="Feature flags can turn it off" hint="Adds a flag step to the rollback checklist." />
                                <SwitchField checked={canary} onChange={setCanary} label="Canary traffic is separable" hint="Adds a canary-first step to the rollback checklist." />
                            </CardContent>
                        </Card>
                    </div>
                )}
            </ReleaseSection>

            <ReleaseSection
                id="release-rollback"
                title="Rollback checklist"
                description="The steps to take when the plan stops. This checklist is a draft: it does not revert anything."
                action={<div className="flex flex-wrap gap-2"><CopyTextButton text={rollbackMarkdown} label="Copy checklist" /><DownloadTextButton filename={`${filePart(title)}-rollback.md`} text={rollbackMarkdown} label="Download" /></div>}
            >
                <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-base">Context</CardTitle>
                            <CardDescription>Pick the environment the rollback would happen in.</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-3">
                            <SelectField<Environment>
                                label="Environment"
                                value={environment}
                                options={[
                                    { value: 'dev', label: 'Dev' },
                                    { value: 'staging', label: 'Staging' },
                                    { value: 'production', label: 'Production' },
                                ]}
                                onChange={(value) => value && setEnvironment(value)}
                            />
                            <p className="text-xs text-muted-foreground">{environment === 'production' ? 'Production steps include announcement and a second approver for data changes.' : 'Non-production steps stay shorter; the same evidence still applies.'}</p>
                        </CardContent>
                    </Card>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {rollback.map((group) => (
                            <div key={group.id} className="rounded-lg border p-3">
                                <h3 className="mb-2 flex items-center gap-2 text-sm font-medium"><Undo2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />{group.title}</h3>
                                <ul className="grid gap-1.5 text-xs">
                                    {group.items.map((item) => <li key={item.id} className="flex gap-2"><span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />{item.label}</li>)}
                                </ul>
                            </div>
                        ))}
                    </div>
                </div>
            </ReleaseSection>

            <ReleaseSection
                id="release-runbook"
                title="Runbook"
                description="A release checklist assembled from the selected train and rollout plan. Tick items locally, then copy or download the markdown."
                action={<div className="flex flex-wrap gap-2"><CopyTextButton text={runbookMarkdown} label="Copy runbook" /><DownloadTextButton filename={`${filePart(title)}-runbook.md`} text={runbookMarkdown} label="Download" /></div>}
            >
                {!train ? (
                    <EmptyState icon={<ListChecksIcon />} title="No train selected">Choose a release train to build its runbook.</EmptyState>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                        {runbook.map((group) => (
                            <Card key={group.id}>
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-base">{group.title}</CardTitle>
                                    <CardDescription>{group.items.filter((item) => checked[item.id]).length} of {group.items.length} ticked</CardDescription>
                                </CardHeader>
                                <CardContent className="grid gap-2">
                                    {group.items.map((item) => (
                                        <label key={item.id} className="flex items-start gap-2 text-sm">
                                            <Checkbox checked={Boolean(checked[item.id])} onCheckedChange={(value) => toggle(item.id, value === true)} className="mt-0.5" />
                                            <span>{item.label}</span>
                                        </label>
                                    ))}
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                )}
            </ReleaseSection>
        </>
    );
}
