import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { CAPABILITY_KINDS, policyConflicts } from '@agent-platform/api-contracts';
import { LayoutGridIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ConfirmDialog, CheckboxGroup, EmptyState, Field, ListSkeleton, LoadingButton, Notice, StatusBadge, SwitchField, SelectField, toast } from '@/components/app/kit';
import { AllowedAiFields, CapabilityPolicyFields, FOLLOW_UP_OPTIONS, INHERIT, KIND_OPTIONS, LabelPicker, LinesField, ProviderFields, ROLE_OPTIONS, ToolPolicyFields } from '@/components/policy-fields';
import { BLOCK_PRESETS, PathList } from '@/components/typed/path-list';
import { Section } from '@/components/projects/section';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';

type Project = InferContractRouterOutputs<AppContract>['policies']['projects']['projects'][number];
type Overrides = NonNullable<Project['policy']>['overrides'];

const ALL_ROLES = ['issue_solver', 'code_reviewer', 'issue_triage'] as const;
const ALL_KINDS = ['issue', 'pull_request'] as const;
const SAME = 'Same as the project';

/** Summary of what an overlay changes, for the list. */
function summarize(policy: NonNullable<Project['policy']>): string[] {
    const o = policy.overrides;
    const out: string[] = [];
    if (!policy.enabled) out.push('Bot off');
    if (o.roles && o.roles.length < ALL_ROLES.length) out.push(`${o.roles.length} of 3 kinds of work`);
    if (o.targetKinds && o.targetKinds.length < ALL_KINDS.length) out.push(o.targetKinds[0] === 'issue' ? 'Issues only' : 'Pull requests only');
    if (o.allowMention === false || o.allowLabel === false || o.allowAssignment === false) out.push('Some triggers off');
    if (o.requireLabels?.length) out.push(`Needs ${o.requireLabels.length} label${o.requireLabels.length === 1 ? '' : 's'}`);
    if (o.blockLabels?.length) out.push(`Blocks ${o.blockLabels.length} label${o.blockLabels.length === 1 ? '' : 's'}`);
    if (o.agentProvider) out.push(`Uses ${o.agentProvider}${o.agentModel ? ` · ${o.agentModel}` : ''}`);
    if (o.createIssues === false || o.createSubAgents === false || o.publishDraftPr === false) out.push('Fewer outputs');
    if (o.followUp) out.push(`Comments: ${o.followUp}`);
    if (o.dailyJobLimit) out.push(`${o.dailyJobLimit} jobs/day max`);
    if (o.monthlyJobLimit) out.push(`${o.monthlyJobLimit} jobs/month max`);
    if (o.allowedProviders?.length || o.allowedModels?.length) out.push('Limited AI choices');
    if (o.blockedPaths?.length) out.push(`${o.blockedPaths.length} blocked path${o.blockedPaths.length === 1 ? '' : 's'}`);
    if (o.allowedTools?.length) out.push(`${o.allowedTools.length} allowed tool${o.allowedTools.length === 1 ? '' : 's'}`);
    if (o.blockedTools?.length) out.push(`${o.blockedTools.length} blocked tool${o.blockedTools.length === 1 ? '' : 's'}`);
    if (o.allowedWebHosts?.length) out.push(`${o.allowedWebHosts.length} web host${o.allowedWebHosts.length === 1 ? '' : 's'}`);
    if (o.allowedCapabilities?.length) out.push(`${o.allowedCapabilities.length} way${o.allowedCapabilities.length === 1 ? '' : 's'} to ask for more`);
    if (o.followReplies === false) out.push('No reply follow-up');
    return out;
}

/** Overlays per board of the code host. An overlay can only narrow what a project allows. */
export function OverlaysTab() {
    const { canWrite } = useAuth();
    const [editing, setEditing] = useState<Project | null>(null);
    const [simulating, setSimulating] = useState<Project | null>(null);
    const projects = useQuery(orpc.policies.projects.queryOptions({ input: {} }));

    return (
        <div className="grid gap-4">
            <Notice tone="info">
                A board overlay applies to every issue and pull request on that board, in any repository. It can only <strong>narrow</strong> a project&apos;s settings (fewer kinds of work, more required labels, a different provider), never allow more.
            </Notice>
            {projects.isLoading ? (
                <ListSkeleton />
            ) : !projects.data?.supported ? (
                <EmptyState icon={<LayoutGridIcon />} title="No boards to show">
                    {projects.data?.hint ?? 'This code host has no boards.'} <Link to="/bot" className="underline">Bot settings</Link>
                </EmptyState>
            ) : (
                <div className="rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Board</TableHead>
                                <TableHead>Overlay</TableHead>
                                <TableHead className="w-0" />
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {projects.data.projects.map((project) => {
                                const lines = project.policy ? summarize(project.policy) : [];
                                return (
                                    <TableRow key={project.id}>
                                        <TableCell>
                                            <div className="font-medium">{project.url ? <a href={project.url} target="_blank" rel="noreferrer" className="hover:underline">{project.title}</a> : project.title}</div>
                                            <div className="text-xs text-muted-foreground">{project.owner}</div>
                                        </TableCell>
                                        <TableCell>
                                            {project.policy ? (
                                                <div className="flex flex-wrap gap-1.5">
                                                    {lines.map((line) => <StatusBadge key={line} tone={line === 'Bot off' ? 'warn' : 'info'}>{line}</StatusBadge>)}
                                                    {!lines.length ? <span className="text-muted-foreground">Same as the project</span> : null}
                                                </div>
                                            ) : <span className="text-muted-foreground">Inherits project settings</span>}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            <div className="flex justify-end gap-2">
                                                <Button size="sm" variant="ghost" onClick={() => setSimulating(project)}>Simulate</Button>
                                                <Button size="sm" variant="outline" disabled={!canWrite} onClick={() => setEditing(project)}>Configure</Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </div>
            )}
            {editing ? <OverlayDialog project={editing} onClose={() => setEditing(null)} /> : null}
            {simulating ? <SimulationDialog project={simulating} onClose={() => setSimulating(null)} /> : null}
        </div>
    );
}

function OverlayDialog({ project, onClose }: { project: Project; onClose: () => void }) {
    const queryClient = useQueryClient();
    const o = project.policy?.overrides ?? {};

    // Labels are per repository: offer those of the projects the bot is enabled in.
    const configs = useQuery(orpc.agentJobs.listRepositories.queryOptions({ input: {} }));
    const enabledRepos = (configs.data?.repositories ?? []).filter((repo) => repo.enabled).map((repo) => repo.repositoryFullName);
    const labelQueries = useQueries({ queries: enabledRepos.map((name) => orpc.codeHost.labels.queryOptions({ input: { repositoryFullName: name } })) });
    const labels = [...new Set(labelQueries.flatMap((query) => query.data?.labels ?? []))];
    // The native toolbox, so the allow/deny lists offer real names and the conflict check knows them.
    const catalogue = useQuery(orpc.toolCatalog.list.queryOptions({ input: {} }));
    const nativeTools = (catalogue.data?.tools ?? []).filter((tool) => tool.source === 'native');

    const [enabled, setEnabled] = useState(project.policy?.enabled ?? true);
    const [roles, setRoles] = useState<string[]>(o.roles ?? [...ALL_ROLES]);
    const [kinds, setKinds] = useState<string[]>(o.targetKinds ?? [...ALL_KINDS]);
    const [mention, setMention] = useState(o.allowMention !== false);
    const [label, setLabel] = useState(o.allowLabel !== false);
    const [assignment, setAssignment] = useState(o.allowAssignment !== false);
    const [requireLabels, setRequireLabels] = useState<string[]>(o.requireLabels ?? []);
    const [blockLabels, setBlockLabels] = useState<string[]>(o.blockLabels ?? []);
    const [provider, setProvider] = useState(o.agentProvider ?? INHERIT);
    const [model, setModel] = useState<string | null>(o.agentModel ?? null);
    const [publish, setPublish] = useState(o.publishDraftPr !== false);
    const [issues, setIssues] = useState(o.createIssues !== false);
    const [subAgents, setSubAgents] = useState(o.createSubAgents !== false);
    const [followUp, setFollowUp] = useState<string>(o.followUp ?? INHERIT);
    const [daily, setDaily] = useState<number>(o.dailyJobLimit ?? 0);
    const [monthly, setMonthly] = useState<number>(o.monthlyJobLimit ?? 0);
    const [allowedProviders, setAllowedProviders] = useState<string[]>(o.allowedProviders ?? []);
    const [allowedModels, setAllowedModels] = useState<string[]>(o.allowedModels ?? []);
    const [blockedPaths, setBlockedPaths] = useState<string[]>(o.blockedPaths ?? []);
    const [allowedTools, setAllowedTools] = useState<string[]>(o.allowedTools ?? []);
    const [blockedTools, setBlockedTools] = useState<string[]>(o.blockedTools ?? []);
    const [allowedWebHosts, setAllowedWebHosts] = useState<string[]>(o.allowedWebHosts ?? []);
    const [allowedCapabilities, setAllowedCapabilities] = useState<string[]>(o.allowedCapabilities ?? []);
    const [followReplies, setFollowReplies] = useState(o.followReplies !== false);

    const done = (message: string) => ({
        onSuccess: () => { toast.success(message); void invalidateRouters(queryClient, 'policies'); onClose(); },
        onError: (error: Error) => toast.error(error.message),
    });
    const save = useMutation(orpc.policies.saveProject.mutationOptions(done('Overlay saved')));
    const remove = useMutation(orpc.policies.removeProject.mutationOptions(done('Overlay removed')));

    // Only differences from "inherit" are stored, so a board follows later project changes unless it overrides them.
    const build = (): Overrides => {
        const overrides: Overrides = {};
        if (roles.length < ALL_ROLES.length) overrides.roles = roles as never;
        if (kinds.length < ALL_KINDS.length) overrides.targetKinds = kinds as never;
        if (!mention) overrides.allowMention = false;
        if (!label) overrides.allowLabel = false;
        if (!assignment) overrides.allowAssignment = false;
        if (requireLabels.length) overrides.requireLabels = requireLabels;
        if (blockLabels.length) overrides.blockLabels = blockLabels;
        if (provider !== INHERIT) { overrides.agentProvider = provider; if (model) overrides.agentModel = model; }
        if (!publish) overrides.publishDraftPr = false;
        if (!issues) overrides.createIssues = false;
        if (!subAgents) overrides.createSubAgents = false;
        if (followUp !== INHERIT) overrides.followUp = followUp as never;
        if (daily > 0) overrides.dailyJobLimit = daily;
        if (monthly > 0) overrides.monthlyJobLimit = monthly;
        if (allowedProviders.length) overrides.allowedProviders = allowedProviders;
        if (allowedModels.length) overrides.allowedModels = allowedModels;
        if (blockedPaths.length) overrides.blockedPaths = blockedPaths;
        if (allowedTools.length) overrides.allowedTools = allowedTools;
        if (blockedTools.length) overrides.blockedTools = blockedTools;
        if (allowedWebHosts.length) overrides.allowedWebHosts = allowedWebHosts;
        if (allowedCapabilities.length) overrides.allowedCapabilities = allowedCapabilities;
        if (!followReplies) overrides.followReplies = false;
        return overrides;
    };

    // Checked before saving, with the same rule the server applies, so a contradiction is caught while editing.
    const conflicts = policyConflicts(build(), { tools: nativeTools.map((tool) => tool.id), capabilities: CAPABILITY_KINDS });

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{project.title}</DialogTitle>
                    <DialogDescription>Board of {project.owner}. Applies to its issues and pull requests in every repository.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-6">
                    <SwitchField checked={enabled} onChange={setEnabled} label="The bot works on items in this board" hint="Turn off to keep the bot out of this board entirely." />

                    <fieldset disabled={!enabled} className="grid min-w-0 gap-6 disabled:pointer-events-none disabled:opacity-50">
                        <Field label="Kinds of work allowed" hint="Unticking narrows the project; ticking something the project forbids changes nothing.">
                            <CheckboxGroup options={[...ROLE_OPTIONS]} value={roles} onChange={setRoles} />
                        </Field>
                        <Field label="On">
                            <CheckboxGroup options={[...KIND_OPTIONS]} value={kinds} onChange={setKinds} />
                        </Field>

                        <Section title="Ways to start work">
                            <SwitchField checked={mention} onChange={setMention} label="Tagging the bot" />
                            <SwitchField checked={label} onChange={setLabel} label="The bot label" />
                            <SwitchField checked={assignment} onChange={setAssignment} label="Assigning the bot" />
                        </Section>

                        <LabelPicker label="Also require one of these labels" labels={labels} value={requireLabels} onChange={setRequireLabels} hint="On top of the project's own requirement." />
                        <LabelPicker label="Also never items with these labels" labels={labels} value={blockLabels} onChange={setBlockLabels} />

                        <Section title="Outputs">
                            <SwitchField checked={publish} onChange={setPublish} label="Open draft pull requests" />
                            <SwitchField checked={issues} onChange={setIssues} label="Allow follow-up issues" />
                            <SwitchField checked={issues && subAgents} disabled={!issues} onChange={setSubAgents} label="Allow sub-agents" />
                            <SwitchField checked={followReplies} onChange={setFollowReplies} label="Keep going when people reply" />
                        </Section>

                        <div className="grid gap-4 sm:grid-cols-2">
                            <ProviderFields inherit provider={provider} model={model} onChange={(next) => { setProvider(next.provider); setModel(next.model); }} />
                            <SelectField
                                label="What it says on the issue"
                                value={followUp}
                                options={[{ value: INHERIT, label: SAME }, ...FOLLOW_UP_OPTIONS.map((entry) => ({ value: entry.value as string, label: entry.label }))]}
                                onChange={setFollowUp}
                                hint="An overlay can only make the bot quieter than the project."
                            />
                            <SelectField
                                label="Jobs per day"
                                value={daily}
                                options={[{ value: 0, label: SAME }, ...[5, 10, 25, 50, 100].map((n) => ({ value: n, label: `At most ${n}` }))]}
                                onChange={(value) => setDaily(value === '' ? 0 : value)}
                                hint="Can only lower the project's limit."
                            />
                            <SelectField
                                label="Jobs per month"
                                value={monthly}
                                options={[{ value: 0, label: SAME }, ...[50, 100, 250, 500, 1000].map((n) => ({ value: n, label: `At most ${n}` }))]}
                                onChange={(value) => setMonthly(value === '' ? 0 : value)}
                                hint="Rolling 30 days. Can only lower the project's limit."
                            />
                        </div>

                        <Section title="Tools, the web and requests">
                            <ToolPolicyFields
                                allowed={allowedTools}
                                blocked={blockedTools}
                                onAllowed={setAllowedTools}
                                onBlocked={setBlockedTools}
                                tools={nativeTools.map((tool) => tool.id)}
                            />
                            <LinesField
                                label="Web hosts it may reach"
                                hint="When set, only these hosts (and the project's own list) stay reachable. Empty = the project's web settings."
                                value={allowedWebHosts}
                                onChange={setAllowedWebHosts}
                                placeholder="pypi.org"
                            />
                            <CapabilityPolicyFields value={allowedCapabilities} onChange={setAllowedCapabilities} />
                            <p className="text-xs text-muted-foreground">
                                Effective here: {allowedTools.length ? `tools ${allowedTools.join(', ')}` : 'every tool the project allows'}
                                {blockedTools.length ? `; never ${blockedTools.join(', ')}` : ''}
                                {allowedWebHosts.length ? `; web ${allowedWebHosts.join(', ')}` : ''}
                                {allowedCapabilities.length ? `; may ask for ${allowedCapabilities.join(', ')}` : ''}.
                            </p>
                        </Section>

                        <AllowedAiFields
                            providers={allowedProviders}
                            models={allowedModels}
                            onProviders={setAllowedProviders}
                            onModels={setAllowedModels}
                            intro="Narrows what the project allows: only providers on both lists stay usable. Leave all unchecked to keep the project's list."
                        />
                        <PathList label="Never touch these paths" hint="Added to the project's blocked paths." value={blockedPaths} onChange={setBlockedPaths} presets={BLOCK_PRESETS} />
                    </fieldset>
                </div>
                {conflicts.length ? (
                    <Notice tone="warn" title="Fix these before saving">
                        <ul className="list-disc pl-5 text-sm">
                            {conflicts.map((conflict) => <li key={`${conflict.field}:${conflict.value}`}>{conflict.message}</li>)}
                        </ul>
                    </Notice>
                ) : null}
                <DialogFooter className="sm:justify-between">
                    {project.policy ? (
                        <ConfirmDialog title="Remove this overlay?" description="The project's settings apply again." confirmLabel="Remove overlay" destructive onConfirm={() => remove.mutate({ projectId: project.id })}>
                            <Button variant="destructive" disabled={remove.isPending}>Remove overlay</Button>
                        </ConfirmDialog>
                    ) : <span />}
                    <div className="flex gap-2">
                        <Button variant="ghost" onClick={onClose}>Cancel</Button>
                        <LoadingButton loading={save.isPending} disabled={!roles.length || !kinds.length || conflicts.length > 0} onClick={() => save.mutate({ projectId: project.id, enabled, overrides: build() })}>Save</LoadingButton>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const SIM_TRIGGERS = [
    { value: 'mention', label: 'Tagging the bot' },
    { value: 'label', label: 'The bot label' },
    { value: 'assignment', label: 'Assignment' },
    { value: 'manual', label: 'Manual / API' },
    { value: 'other', label: 'Other' },
] as const;

const SIM_ROLES = [
    { value: '', label: 'Any role the policy allows' },
    { value: 'issue_solver', label: 'Solve issues' },
    { value: 'code_reviewer', label: 'Review pull requests' },
    { value: 'issue_triage', label: 'Triage issues' },
] as const;

/** Dry-run a hypothetical job. Nothing is started or written; the answer names the rule that decided. */
function SimulationDialog({ project, onClose }: { project: Project; onClose: () => void }) {
    const configs = useQuery(orpc.agentJobs.listRepositories.queryOptions({ input: {} }));
    const repos = (configs.data?.repositories ?? []).filter((repo) => repo.repositoryFullName);
    const [repoKey, setRepoKey] = useState(repos[0] ? `${repos[0].sourcePlugin}\u0000${repos[0].repositoryFullName}` : '');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const [trigger, setTrigger] = useState<(typeof SIM_TRIGGERS)[number]['value']>('mention');
    const [role, setRole] = useState('');
    const [labels, setLabels] = useState<string[]>([]);
    const [paths, setPaths] = useState<string[]>([]);
    const [tools, setTools] = useState<string[]>([]);
    const [webHosts, setWebHosts] = useState<string[]>([]);
    const [capabilities, setCapabilities] = useState<string[]>([]);
    const [dailyUsed, setDailyUsed] = useState(0);
    const [monthlyUsed, setMonthlyUsed] = useState(0);
    const [budgetBlocked, setBudgetBlocked] = useState(false);
    const [approval, setApproval] = useState<'none' | 'before' | 'after'>('none');
    const [provider, setProvider] = useState('');
    const [model, setModel] = useState('');

    const simulate = useMutation(orpc.policies.simulate.mutationOptions());
    const repo = repos.find((entry) => `${entry.sourcePlugin}\u0000${entry.repositoryFullName}` === repoKey);

    const run = () =>
        simulate.mutate({
            ...(repo ? { source: repo.sourcePlugin, scope: repo.repositoryFullName } : {}),
            projectIds: [project.id],
            job: {
                kind,
                labels,
                trigger,
                ...(role ? { role: role as 'issue_solver' | 'code_reviewer' | 'issue_triage' } : {}),
                ...(provider ? { provider } : {}),
                ...(model ? { model } : {}),
                paths,
                tools,
                webHosts,
                capabilities,
                dailyUsed,
                monthlyUsed,
                budgetBlocked,
                approval,
            },
        });

    const result = simulate.data;
    const tone = result?.decision === 'allow' ? 'info' : result?.decision === 'needs-approval' ? 'warn' : 'err';

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Simulate · {project.title}</DialogTitle>
                    <DialogDescription>Checks the saved repository policy and this board’s overlay. It never starts a job or changes anything.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                        label="Repository policy"
                        value={repoKey}
                        options={repos.map((entry) => ({ value: `${entry.sourcePlugin}\u0000${entry.repositoryFullName}`, label: `${entry.repositoryFullName} (${entry.sourcePlugin})` }))}
                        onChange={setRepoKey}
                        placeholder="Built-in defaults (usually off)"
                        hint="The repository policy the board overlay narrows."
                    />
                    <SelectField label="Kind" value={kind} options={[...KIND_OPTIONS]} onChange={(value) => setKind((value || 'issue') as 'issue' | 'pull_request')} />
                    <SelectField label="How work arrives" value={trigger} options={[...SIM_TRIGGERS]} onChange={(value) => setTrigger((value || 'mention') as typeof trigger)} />
                    <SelectField label="Role" value={role} options={[...SIM_ROLES]} onChange={setRole} />
                    <SelectField label="Tool approval" value={approval} options={[{ value: 'none', label: 'None' }, { value: 'before', label: 'Before the call' }, { value: 'after', label: 'After the call' }]} onChange={(value) => setApproval((value || 'none') as typeof approval)} />
                    <Field label="Daily jobs already used"><Input type="number" min={0} value={dailyUsed} onChange={(event) => setDailyUsed(Math.max(0, Number(event.target.value) || 0))} /></Field>
                    <Field label="Monthly jobs already used"><Input type="number" min={0} value={monthlyUsed} onChange={(event) => setMonthlyUsed(Math.max(0, Number(event.target.value) || 0))} /></Field>
                    <Field label="Provider / model"><div className="flex gap-2"><Input placeholder="provider" value={provider} onChange={(event) => setProvider(event.target.value)} /><Input placeholder="model" value={model} onChange={(event) => setModel(event.target.value)} /></div></Field>
                    <div className="sm:col-span-2"><SwitchField checked={budgetBlocked} onChange={setBudgetBlocked} label="The monthly budget is exhausted" /></div>
                    <div className="sm:col-span-2 grid gap-4">
                        <LinesField label="Labels on the item" value={labels} onChange={setLabels} placeholder="bug" rows={2} />
                        <LinesField label="Paths the job would change" value={paths} onChange={setPaths} placeholder="src/index.ts" rows={2} />
                        <LinesField label="Tools it would call" value={tools} onChange={setTools} placeholder="run_command" rows={2} />
                        <LinesField label="Web hosts it would reach" value={webHosts} onChange={setWebHosts} placeholder="pypi.org" rows={2} />
                        <LinesField label="Capabilities it would ask for" value={capabilities} onChange={setCapabilities} placeholder="budget" rows={2} />
                    </div>
                </div>
                {result ? (
                    <Notice tone={tone} title={`${result.decision[0].toUpperCase()}${result.decision.slice(1)}${result.rule ? ` · ${result.rule}` : ''}`}>
                        <p className="text-sm">{result.reason}</p>
                        <ul className="mt-2 list-disc pl-5 text-sm">
                            {result.checks.map((check) => <li key={check.rule} className={check.ok ? 'text-muted-foreground' : ''}>{check.rule}: {check.reason}</li>)}
                        </ul>
                    </Notice>
                ) : simulate.isError ? <Notice tone="err" title="Simulation failed">{(simulate.error as Error).message}</Notice> : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Close</Button>
                    <LoadingButton loading={simulate.isPending} onClick={run}>Run simulation</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
