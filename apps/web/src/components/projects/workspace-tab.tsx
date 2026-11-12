import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PlusIcon, ShieldCheckIcon, Trash2Icon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { ConfirmDialog, Field, ListSkeleton, LoadingButton, SelectField, SwitchField, toast } from '@/components/app/kit';
import { ReachableList, useReachable } from '@/components/links/shared';
import { Combobox } from '@/components/typed/combobox';
import { Section } from '@/components/projects/section';
import type { TabProps } from '@/components/projects/types';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const PLACEHOLDER = 'Backend lives in acme/api (write). Shared types in acme/types (read-only). Never touch infra/.';

/** Instructions for the agent, the repositories it may use besides the project's own, and the access-request switch. */
export function WorkspaceTab({ draft, set, where, platforms }: TabProps) {
    const { canWrite } = useAuth();
    const instructionsId = useId();
    const queryClient = useQueryClient();
    const input = { sourcePlugin: where.platform, sourceScope: where.id };
    const list = useQuery(orpc.projects.listRepositories.queryOptions({ input }));
    const codePlatforms = platforms.filter((platform) => platform.provides.includes('code-host') && platform.enabled && platform.configured);
    const nameOf = (id: string) => platforms.find((platform) => platform.id === id)?.name ?? id;

    const [codePlugin, setCodePlugin] = useState(codePlatforms[0]?.id ?? '');
    const [repository, setRepository] = useState('');
    const [access, setAccess] = useState<'read' | 'write'>('read');
    const [purpose, setPurpose] = useState('');
    const [error, setError] = useState<string | null>(null);
    const suggestions = useQuery({ ...orpc.codeHost.repositories.queryOptions({ input: { platform: codePlugin } }), enabled: Boolean(codePlugin) && canWrite });
    const datalistId = useId();
    const linked = useReachable(where.platform, where.id, 'code-read').targets.filter((target) => target.kind === 'repository');
    const linkedHere = linked.filter((target) => target.platform === codePlugin);

    const refresh = () => void invalidateRouters(queryClient, 'projects');
    const save = useMutation(
        orpc.projects.saveRepository.mutationOptions({
            onSuccess: () => { toast.success('Repository added'); setRepository(''); setPurpose(''); setError(null); refresh(); },
            // The server says why when the bot cannot reach the repository.
            onError: (failure) => { setError(failure.message); toast.error(failure.message); },
        }),
    );
    const remove = useMutation(orpc.projects.removeRepository.mutationOptions({ onSuccess: () => { toast.success('Repository removed'); refresh(); }, onError: (failure) => toast.error(failure.message) }));

    const repos = list.data?.repositories ?? [];

    return (
        <div className="grid gap-8">
            <Alert>
                <ShieldCheckIcon />
                <AlertTitle>What the agent can touch</AlertTitle>
                <AlertDescription>The agent works in the project&apos;s code repository. It can read or write the repositories listed here and nothing else. If it needs more it asks, and an administrator decides.</AlertDescription>
            </Alert>

            <Section title="Instructions" hint="Tell the agent how this project works and where code goes. It reads this at the start of every job.">
                <Field htmlFor={instructionsId}>
                    <Textarea id={instructionsId} rows={6} maxLength={20000} value={draft.instructions} placeholder={PLACEHOLDER} className="resize-y" onChange={(event) => set({ instructions: event.target.value })} />
                </Field>
            </Section>

            <Section
                title="Repositories"
                hint={<><strong>Read</strong>: the agent can look at it for context. <strong>Write</strong>: the agent can change it; its changes are published as their own draft PR/MR in that repository. Changes here apply immediately.</>}
            >
                {list.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : (
                    <div className="rounded-lg border">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Repository</TableHead>
                                    <TableHead>Access</TableHead>
                                    <TableHead>Purpose</TableHead>
                                    <TableHead className="w-0"><span className="sr-only">Remove</span></TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {!repos.length ? (
                                    <TableRow>
                                        <TableCell colSpan={4} className="whitespace-normal text-center text-muted-foreground">No other repositories: the agent only uses the project&apos;s code repository.</TableCell>
                                    </TableRow>
                                ) : null}
                                {repos.map((repo) => (
                                    <TableRow key={repo.id}>
                                        <TableCell>
                                            <div className="font-medium">{repo.repository}</div>
                                            <div className="text-xs text-muted-foreground">{nameOf(repo.codePlugin)}</div>
                                        </TableCell>
                                        <TableCell><Badge variant={repo.access === 'write' ? 'default' : 'secondary'}>{repo.access === 'write' ? 'Write' : 'Read'}</Badge></TableCell>
                                        <TableCell className="max-w-xs whitespace-normal text-muted-foreground">{repo.purpose || '—'}</TableCell>
                                        <TableCell>
                                            {canWrite ? (
                                                <ConfirmDialog title={`Remove ${repo.repository}?`} description="The agent loses access to it from the next job on." confirmLabel="Remove" destructive onConfirm={() => remove.mutate({ id: repo.id })}>
                                                    <Button type="button" size="icon-sm" variant="ghost" className="text-destructive" aria-label={`Remove ${repo.repository}`}><Trash2Icon /></Button>
                                                </ConfirmDialog>
                                            ) : null}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}

                {canWrite ? (
                    <div className="grid gap-3 rounded-lg border p-3">
                        <p className="text-sm font-medium">Add a repository</p>
                        {codePlatforms.length ? (
                            <>
                                <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                                    <SelectField label="Platform" value={codePlugin} options={codePlatforms.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setCodePlugin} />
                                    <Field label="Repository" htmlFor={datalistId + 'r'} hint="Pick from the platform's repositories (linked ones first), or search for a full name.">
                                        <Combobox
                                            id={datalistId + 'r'}
                                            value={repository}
                                            onChange={setRepository}
                                            allowCustom
                                            placeholder="Choose a repository…"
                                            searchPlaceholder="Search or type owner/name"
                                            options={[
                                                ...linkedHere.map((target) => ({ value: target.scope, hint: `Linked: via ${target.via.join(', ')}` })),
                                                ...(suggestions.data?.repositories ?? []).filter((repo) => !linkedHere.some((target) => target.scope === repo.fullName)).map((repo) => ({ value: repo.fullName })),
                                            ]}
                                        />
                                    </Field>
                                </div>
                                <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
                                    <Field label="Access">
                                        <ToggleGroup type="single" variant="outline" value={access} onValueChange={(value) => value && setAccess(value as 'read' | 'write')} aria-label="Access">
                                            <ToggleGroupItem value="read">Read</ToggleGroupItem>
                                            <ToggleGroupItem value="write">Write</ToggleGroupItem>
                                        </ToggleGroup>
                                    </Field>
                                    <Field label="Purpose" htmlFor={datalistId + 'p'}>
                                        <Input id={datalistId + 'p'} value={purpose} maxLength={1000} placeholder="Shared API types the backend imports" onChange={(event) => setPurpose(event.target.value)} />
                                    </Field>
                                </div>
                                {error ? (
                                    <Alert variant="destructive">
                                        <AlertTitle>Could not add the repository</AlertTitle>
                                        <AlertDescription>{error}</AlertDescription>
                                    </Alert>
                                ) : null}
                                <div>
                                    <LoadingButton
                                        type="button"
                                        loading={save.isPending}
                                        disabled={!repository.trim()}
                                        onClick={() => { setError(null); save.mutate({ ...input, codePlugin, repository: repository.trim(), access, purpose: purpose.trim() }); }}
                                    >
                                        <PlusIcon />Add repository
                                    </LoadingButton>
                                </div>
                            </>
                        ) : (
                            <p className="text-sm text-muted-foreground">Connect a code platform first.</p>
                        )}
                    </div>
                ) : null}
            </Section>

            <Section
                title="Reachable through links"
                hint={<>What <Link to="/links" className="underline">platform links</Link> give this project, on top of the list above. Linked repositories do not need approval when the agent asks for them; others do.</>}
            >
                {linked.length ? <ReachableList targets={linked} showCapabilities /> : <p className="text-sm text-muted-foreground">No link covers this project.</p>}
            </Section>

            <Section title="Autonomy" hint={<>How much the agent may involve people. Single epics, boards or repositories can differ: see <Link to="/scopes" className="underline">Scoped settings</Link>.</>}>
                <SelectField
                    label="Mode"
                    value={draft.autonomy}
                    options={[
                        { value: 'interactive', label: 'Interactive: it may ask questions and request access' },
                        { value: 'autonomous', label: 'Fully autonomous: it decides alone and never waits for a person' },
                    ]}
                    onChange={(autonomy) => autonomy && set({ autonomy })}
                    hint={draft.autonomy === 'autonomous' ? 'It makes its own assumptions and lists them in the summary. Only repositories a link already allows are added; nothing waits for an administrator.' : 'It can pause the job to ask you (forms, choices) or an administrator (access).'}
                />
            </Section>

            <Section title="Care" hint="How much checking a run gets. “Fits the task” reads each ticket and decides: a typo is just done, an ordinary change is checked by a verifier afterwards, a risky one is first read by an advisor.">
                <SelectField
                    label="Effort"
                    value={draft.effort}
                    options={[
                        { value: 'auto', label: 'Fits the task (recommended)' },
                        { value: 'quick', label: 'Quick: just do it, no second look' },
                        { value: 'standard', label: 'Standard: a read-only verifier checks the change, one fix round' },
                        { value: 'thorough', label: 'Thorough: an advisor plans first, then the verifier checks' },
                    ]}
                    onChange={(effort) => effort && set({ effort })}
                    hint="The advisor and the verifier can only read: they cannot change files. A pinned level applies to every ticket of the project."
                />
            </Section>

            <Section title="Tools" hint="How much of the agent's own toolbox it gets. MCP tools you enabled are not affected.">
                <SelectField
                    label="Toolbox"
                    value={draft.toolPreset}
                    options={[
                        { value: 'full', label: 'Everything: files, shell, git checks, plan' },
                        { value: 'no-shell', label: 'No shell: it can change files but runs no commands' },
                        { value: 'read-only', label: 'Read-only: it can look, search and plan, nothing else' },
                    ]}
                    onChange={(toolPreset) => toolPreset && set({ toolPreset })}
                    hint="A harness may narrow the tools further; the stricter side wins. Reviews and triage are always read-only."
                />
            </Section>

            <Section title="Access requests">
                <SwitchField
                    checked={draft.allowAccessRequests}
                    onChange={(allowAccessRequests) => set({ allowAccessRequests })}
                    label="Let the agent request access to other repositories"
                    hint="An administrator approves or denies each request in Approvals, for one job or for the whole project."
                />
            </Section>
        </div>
    );
}
