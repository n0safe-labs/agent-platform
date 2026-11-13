import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon, Trash2Icon, WaypointsIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { CheckboxGroup, ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, PageHeader, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { ProviderFields, ROLE_OPTIONS, KIND_OPTIONS } from '@/components/policy-fields';
import { NamePattern } from '@/components/typed/name-pattern';
import { TagInput } from '@/components/typed/tag-input';
import { useProjectSuggestions, useRepositorySuggestions } from '@/components/typed/suggestions';
import { Section } from '@/components/projects/section';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

export const Route = createFileRoute('/routing')({
    head: () => ({ meta: [{ title: 'AI routing · Agent Platform' }] }),
    component: RoutingPage,
});

type Outputs = InferContractRouterOutputs<AppContract>;
type Rule = Outputs['routing']['list']['rules'][number];
type Platform = Outputs['codeHost']['platforms']['platforms'][number];

const WORK_CHOICES: Array<{ value: 'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester'; label: string }> = [
    { value: 'issue_solver', label: 'Solve an issue' },
    { value: 'code_reviewer', label: 'Review a pull request' },
    { value: 'issue_triage', label: 'Triage an issue' },
    { value: 'qa_tester', label: 'Test an environment' },
];

function RoutingPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const [editing, setEditing] = useState<Rule | 'new' | null>(null);

    const ready = mounted && isMember;
    const rules = useQuery({ ...orpc.routing.list.queryOptions({ input: {} }), enabled: ready });
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });

    const refresh = () => void invalidateRouters(queryClient, 'routing');
    const onError = (error: Error) => toast.error(error.message);
    const update = useMutation(orpc.routing.update.mutationOptions({ onSuccess: refresh, onError }));
    const remove = useMutation(orpc.routing.remove.mutationOptions({ onSuccess: () => { toast.success('Rule deleted'); refresh(); }, onError }));
    const reorder = useMutation(orpc.routing.reorder.mutationOptions({ onSuccess: refresh, onError }));

    const list = rules.data?.rules ?? [];
    const move = (index: number, by: -1 | 1) => {
        const ids = list.map((rule) => rule.id);
        const target = index + by;
        if (target < 0 || target >= ids.length) return;
        [ids[index], ids[target]] = [ids[target], ids[index]];
        reorder.mutate({ ids });
    };
    const addButton = (label: string) => (
        <Button onClick={() => setEditing('new')}><PlusIcon />{label}</Button>
    );

    return (
        <div>
            <PageHeader
                title="AI routing"
                description="Choose which AI serves which work. Rules are checked from the top; the first one that fits decides the provider and model. When none fits, the project's own choice is used."
                actions={isAdmin ? addButton('Add a rule') : undefined}
            />

            <div className="grid gap-6">
                <Card>
                    <CardHeader>
                        <CardTitle>Rules</CardTitle>
                        {list.length ? <CardDescription>{list.length} {list.length === 1 ? 'rule' : 'rules'}, in the order they are checked</CardDescription> : null}
                    </CardHeader>
                    <CardContent>
                        {!mounted || rules.isLoading ? (
                            <ListSkeleton rows={2} />
                        ) : rules.isError ? (
                            <Notice tone="err" title="Could not load the routing rules">
                                {rules.error.message} <Button size="sm" variant="outline" onClick={() => void rules.refetch()}>Retry</Button>
                            </Notice>
                        ) : !list.length ? (
                            <EmptyState icon={<WaypointsIcon />} title="No routing rules yet" action={isAdmin ? addButton('Add the first rule') : undefined}>
                                Every project uses the AI provider set in its own settings. Add a rule to send specific work, such as one repository, one project or all pull request reviews, to a particular provider.
                            </EmptyState>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-9">#</TableHead>
                                        <TableHead>When</TableHead>
                                        <TableHead>Use</TableHead>
                                        <TableHead>On</TableHead>
                                        <TableHead className="w-0"><span className="sr-only">Actions</span></TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {list.map((rule, index) => (
                                        <TableRow key={rule.id} className={cn(!rule.enabled && 'opacity-60')}>
                                            <TableCell className="text-muted-foreground">{index + 1}</TableCell>
                                            <TableCell className="whitespace-normal">
                                                <div className="font-medium">{rule.name || 'Untitled rule'}</div>
                                                <div className="text-xs text-muted-foreground">{rule.summary}</div>
                                            </TableCell>
                                            <TableCell>
                                                <Badge variant="secondary">{rule.agentProvider}</Badge>
                                                {rule.agentModel ? <span className="text-muted-foreground"> · {rule.agentModel}</span> : null}
                                            </TableCell>
                                            <TableCell>
                                                <SwitchField
                                                    checked={rule.enabled}
                                                    disabled={!isAdmin || update.isPending}
                                                    title={`Enabled: ${rule.name || rule.summary}`}
                                                    onChange={(enabled) => { const { id, position: _p, summary: _s, ...body } = rule; update.mutate({ id, ...body, enabled }); }}
                                                />
                                            </TableCell>
                                            <TableCell>
                                                {isAdmin ? (
                                                    <div className="flex justify-end gap-1">
                                                        <Button size="icon-sm" variant="ghost" disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)} aria-label="Check this rule earlier"><ArrowUpIcon /></Button>
                                                        <Button size="icon-sm" variant="ghost" disabled={index === list.length - 1 || reorder.isPending} onClick={() => move(index, 1)} aria-label="Check this rule later"><ArrowDownIcon /></Button>
                                                        <Button size="icon-sm" variant="ghost" onClick={() => setEditing(rule)} aria-label="Edit rule"><PencilIcon /></Button>
                                                        <ConfirmDialog
                                                            title={`Delete “${rule.name || rule.summary}”?`}
                                                            description="The scope it covered falls back to the provider set in its project. The work it routed is not affected."
                                                            confirmLabel="Delete rule"
                                                            destructive
                                                            onConfirm={() => remove.mutate({ id: rule.id })}
                                                        >
                                                            <Button size="icon-sm" variant="ghost" className="text-destructive" aria-label="Delete rule"><Trash2Icon /></Button>
                                                        </ConfirmDialog>
                                                    </div>
                                                ) : null}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </CardContent>
                </Card>

                <TryIt platforms={platforms.data?.platforms ?? []} />
            </div>

            {editing ? <RuleDialog rule={editing === 'new' ? null : editing} platforms={platforms.data?.platforms ?? []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> : null}
        </div>
    );
}

/** "Which AI would serve this work?": the same code path a job takes, without creating one. */
function TryIt({ platforms }: { platforms: Platform[] }) {
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    const [scopeKey, setScopeKey] = useState('');
    const [role, setRole] = useState<'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester'>('issue_solver');
    const [labels, setLabels] = useState<string[]>([]);
    const test = useMutation(orpc.routing.test.mutationOptions({ onError: (error) => toast.error(error.message) }));
    const list = scopes.data?.scopes ?? [];
    const chosen = list.find((scope) => `${scope.platform}\u0000${scope.id}` === scopeKey);
    const nameOf = (id: string) => platforms.find((platform) => platform.id === id)?.name ?? id;

    return (
        <Card>
            <CardHeader>
                <CardTitle>Try it</CardTitle>
                <CardDescription>Pick a place and the kind of work, and see which provider would be used and why.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                        label="Where"
                        value={scopeKey}
                        placeholder={scopes.isLoading ? 'Loading…' : 'Choose a repository or project'}
                        options={list.map((scope) => ({ value: `${scope.platform}\u0000${scope.id}`, label: `${scope.platformName} · ${scope.label}` }))}
                        onChange={setScopeKey}
                    />
                    <SelectField
                        label="Work"
                        value={role}
                        options={WORK_CHOICES}
                        onChange={(value) => value && setRole(value)}
                    />
                </div>
                <Field label="Labels on the item (optional)" hint="Type a label and press Enter, or pick one.">
                    <TagInput value={labels} onChange={setLabels} placeholder="Add a label" emptyLabel="No labels" aria-label="Labels on the item" />
                </Field>
                <div>
                    <LoadingButton
                        disabled={!chosen}
                        loading={test.isPending}
                        onClick={() => chosen && test.mutate({ sourcePlugin: chosen.platform, scope: chosen.id, role, kind: role === 'code_reviewer' ? 'pull_request' : 'issue', labels })}
                    >
                        Which AI?
                    </LoadingButton>
                </div>
                {test.data ? (
                    <Notice tone={test.data.problem ? 'warn' : 'ok'} title={`${test.data.provider}${test.data.model ? ` · ${test.data.model}` : ''}`}>
                        <div>{test.data.rule ? <>Decided by the rule <strong>{test.data.rule.name || 'Untitled rule'}</strong> ({test.data.rule.summary}).</> : 'No rule fits: the project\'s own provider is used.'}</div>
                        <div>{test.data.codeTarget ? <>The code would be in <strong>{nameOf(test.data.codeTarget.plugin)}: {test.data.codeTarget.repository}</strong>.</> : 'There is no code repository to work in yet.'}</div>
                        {test.data.problem ? <div className="mt-1.5"><strong>Problem:</strong> {test.data.problem}</div> : null}
                    </Notice>
                ) : null}
            </CardContent>
        </Card>
    );
}

function RuleDialog({ rule, platforms, onClose, onSaved }: { rule: Rule | null; platforms: Platform[]; onClose: () => void; onSaved: () => void }) {
    const [name, setName] = useState(rule?.name ?? '');
    // '' means "any" for the two platform pickers.
    const [sourcePlugin, setSourcePlugin] = useState(rule?.sourcePlugin ?? '');
    const [scopePattern, setScopePattern] = useState(rule?.scopePattern ?? '');
    const [codePlugin, setCodePlugin] = useState(rule?.codePlugin ?? '');
    const [repositoryPattern, setRepositoryPattern] = useState(rule?.repositoryPattern ?? '');
    const [roles, setRoles] = useState<string[]>(rule?.roles ?? []);
    const [kinds, setKinds] = useState<string[]>(rule?.kinds ?? []);
    const [labels, setLabels] = useState<string[]>(rule?.labels ?? []);
    const projectNames = useProjectSuggestions(sourcePlugin || undefined);
    const repositoryNames = useRepositorySuggestions(codePlugin || undefined);
    const [provider, setProvider] = useState(rule?.agentProvider ?? '');
    const [model, setModel] = useState<string | null>(rule?.agentModel ?? null);
    const [enabled, setEnabled] = useState(rule?.enabled ?? true);

    const done = { onSuccess: () => { toast.success(rule ? 'Rule saved' : 'Rule added'); onSaved(); }, onError: (error: Error) => toast.error(error.message) };
    const create = useMutation(orpc.routing.create.mutationOptions(done));
    const update = useMutation(orpc.routing.update.mutationOptions(done));
    const sources = platforms.filter((platform) => platform.provides.includes('work-source'));
    const codes = platforms.filter((platform) => platform.provides.includes('code-host'));

    const body = () => ({
        name,
        enabled,
        sourcePlugin: sourcePlugin || null,
        // "Anything" is the same as no condition.
        scopePattern: scopePattern.trim() && scopePattern.trim() !== '*' ? scopePattern.trim() : null,
        codePlugin: codePlugin || null,
        repositoryPattern: repositoryPattern.trim() && repositoryPattern.trim() !== '*' ? repositoryPattern.trim() : null,
        roles: roles as Array<'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester'>,
        kinds: kinds as Array<'issue' | 'pull_request'>,
        labels,
        agentProvider: provider,
        agentModel: model,
    });

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{rule ? 'Edit rule' : 'Add a rule'}</DialogTitle>
                    <DialogDescription>Leave a condition empty to mean “any”. All the conditions you set must fit.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-6">
                    <TextField label="Name (optional)" value={name} maxLength={80} placeholder="Deployer on 9router" onChange={setName} />

                    <Section title="When the work…">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <SelectField label="Comes from" value={sourcePlugin} clearLabel="Any platform" options={sources.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setSourcePlugin} />
                            <NamePattern label="In this repository or project" value={scopePattern} onChange={setScopePattern} suggestions={projectNames} valueLabel="Project" />
                            <SelectField label="Is applied in code on" value={codePlugin} clearLabel="Any code platform" options={codes.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setCodePlugin} />
                            <NamePattern label="In this code repository" value={repositoryPattern} onChange={setRepositoryPattern} suggestions={repositoryNames} valueLabel="Repository" />
                        </div>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Kind of work"><CheckboxGroup options={[...ROLE_OPTIONS]} value={roles} onChange={setRoles} /></Field>
                            <Field label="On"><CheckboxGroup options={[...KIND_OPTIONS]} value={kinds} onChange={setKinds} /></Field>
                        </div>
                        <Field label="With one of these labels" hint="Empty = any item.">
                            <TagInput value={labels} onChange={setLabels} placeholder="Add a label" emptyLabel="Any item" aria-label="With one of these labels" />
                        </Field>
                    </Section>

                    <Section title="…use this AI">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <ProviderFields provider={provider} model={model} onChange={(next) => { setProvider(next.provider); setModel(next.model); }} />
                        </div>
                        {!provider ? <p className="text-xs text-destructive">Pick a provider.</p> : null}
                    </Section>

                    <SwitchField checked={enabled} onChange={setEnabled} label="Rule is on" hint="A rule that is off is kept but never checked." />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton disabled={!provider} loading={create.isPending || update.isPending} onClick={() => (rule ? update.mutate({ id: rule.id, ...body() }) : create.mutate(body()))}>
                        {rule ? 'Save rule' : 'Add rule'}
                    </LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
