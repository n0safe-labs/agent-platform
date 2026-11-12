import { useId, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { CheckboxGroup, Field, LoadingButton, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { KIND_OPTIONS, ROLE_OPTIONS } from '@/components/policy-fields';
import { NamePattern } from '@/components/typed/name-pattern';
import { TagInput } from '@/components/typed/tag-input';
import { Section } from '@/components/projects/section';
import { CAPABILITIES, type Capability, type PlatformLink } from '@/components/links/shared';
import type { Platform } from '@/components/projects/types';
import { orpc } from '@/lib/api';

/** Create or edit a link. The server's readable refusal (target cannot host code, ...) is shown inline and as a toast. */
export function LinkEditor({ link, platforms, onClose, onSaved }: { link: PlatformLink | null; platforms: Platform[]; onClose: () => void; onSaved: () => void }) {
    const [name, setName] = useState(link?.name ?? '');
    const [enabled, setEnabled] = useState(link?.enabled ?? true);
    const [sourcePlugin, setSourcePlugin] = useState(link?.sourcePlugin ?? '');
    const [sourcePattern, setSourcePattern] = useState(link?.sourcePattern ?? '');
    const [targetPlugin, setTargetPlugin] = useState(link?.targetPlugin ?? '');
    const [targetPattern, setTargetPattern] = useState(link?.targetPattern ?? '');
    const [caps, setCaps] = useState<Capability[]>(link?.capabilities ?? []);
    const [roles, setRoles] = useState<string[]>(link?.roles ?? []);
    const [kinds, setKinds] = useState<string[]>(link?.kinds ?? []);
    const [labels, setLabels] = useState<string[]>(link?.labels ?? []);
    const [error, setError] = useState<string | null>(null);
    const ids = useId();

    const sources = platforms.filter((platform) => platform.provides.includes('work-source'));
    const targets = platforms.filter((platform) => platform.enabled);
    const codeTarget = caps.includes('code-read') || caps.includes('code-write');
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    const repositories = useQuery({ ...orpc.codeHost.repositories.queryOptions({ input: { platform: targetPlugin } }), enabled: Boolean(targetPlugin) && codeTarget });
    const sourceSuggestions = [...new Set((scopes.data?.scopes ?? []).filter((scope) => !sourcePlugin || scope.platform === sourcePlugin).map((scope) => scope.id))];
    const targetSuggestions = codeTarget
        ? (repositories.data?.repositories ?? []).map((repo) => repo.fullName)
        : (scopes.data?.scopes ?? []).filter((scope) => scope.platform === targetPlugin).map((scope) => scope.id);

    const done = {
        onSuccess: () => { toast.success(link ? 'Link saved' : 'Link added'); onSaved(); },
        onError: (failure: Error) => { setError(failure.message); toast.error(failure.message); },
    };
    const create = useMutation(orpc.links.create.mutationOptions(done));
    const update = useMutation(orpc.links.update.mutationOptions(done));

    // Write implies read: it is shown ticked and locked, and sent explicitly.
    const toggle = (id: Capability, on: boolean) => setCaps((current) => (on ? [...current, id] : current.filter((entry) => entry !== id)));
    const write = caps.includes('code-write');
    const valid = caps.length > 0 && Boolean(targetPlugin);
    const body = () => ({
        name: name.trim() || undefined,
        enabled,
        sourcePlugin: sourcePlugin || null,
        sourcePattern: sourcePattern.trim() && sourcePattern.trim() !== '*' ? sourcePattern.trim() : null,
        targetPlugin,
        targetPattern: targetPattern.trim() || undefined,
        capabilities: write && !caps.includes('code-read') ? [...caps, 'code-read' as const] : caps,
        roles,
        kinds: kinds as Array<'issue' | 'pull_request'>,
        labels,
    });
    const submit = () => { setError(null); if (link) update.mutate({ id: link.id, ...body() }); else create.mutate(body()); };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{link ? 'Edit link' : 'Add a link'}</DialogTitle>
                    <DialogDescription>Work from the source may use the target for what you tick below. Leave a condition empty to mean “any”.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-6">
                    <TextField label="Name (optional)" value={name} maxLength={120} placeholder="Jira PROJ to GitLab acme" onChange={setName} />

                    <Section title="Source: where the work comes from">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <SelectField label="Platform" value={sourcePlugin} clearLabel="Any platform" options={sources.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setSourcePlugin} />
                            <NamePattern label="Project or repository" hint="Which projects this link applies to." value={sourcePattern} onChange={setSourcePattern} suggestions={sourceSuggestions} valueLabel="Project" />
                        </div>
                    </Section>

                    <Section title="Target: what it may use">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <SelectField label="Platform" value={targetPlugin} placeholder="Choose a platform" options={targets.map((platform) => ({ value: platform.id, label: platform.name }))} onChange={setTargetPlugin} />
                            <NamePattern label="Repositories or projects" hint={codeTarget ? 'Suggestions are the platform\'s repositories.' : 'Suggestions are the platform\'s projects.'} value={targetPattern} onChange={setTargetPattern} suggestions={targetSuggestions} valueLabel={codeTarget ? 'Repository' : 'Project'} />
                        </div>
                    </Section>

                    <Section title="What it allows">
                        <div className="grid gap-3 rounded-md border p-3">
                            {CAPABILITIES.map(({ id, label, hint }) => {
                                const implied = id === 'code-read' && write;
                                return (
                                    <Label key={id} className="items-start gap-2 font-normal">
                                        <Checkbox className="mt-0.5" checked={implied || caps.includes(id)} disabled={implied} onCheckedChange={(on) => toggle(id, on === true)} />
                                        <span className="grid gap-0.5">
                                            <strong className="font-medium">{label}{implied ? ' (included with Write code)' : ''}</strong>
                                            <span className="text-xs text-muted-foreground">{hint}</span>
                                        </span>
                                    </Label>
                                );
                            })}
                        </div>
                        {!caps.length ? <p className="text-xs text-destructive">Tick at least one.</p> : null}
                    </Section>

                    <Section title="Only when (optional)" hint="All the conditions you set must fit.">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Kind of work"><CheckboxGroup options={[...ROLE_OPTIONS]} value={roles} onChange={setRoles} /></Field>
                            <Field label="On"><CheckboxGroup options={[...KIND_OPTIONS]} value={kinds} onChange={setKinds} /></Field>
                        </div>
                        <Field label="With one of these labels" hint="Empty = any item.">
                            <TagInput value={labels} onChange={setLabels} placeholder="Add a label" emptyLabel="Any item" aria-label="With one of these labels" />
                        </Field>
                    </Section>

                    <SwitchField checked={enabled} onChange={setEnabled} label="Link is on" hint="A link that is off is kept but never applied." />
                    {error ? <Alert variant="destructive"><AlertTitle>Could not save the link</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton disabled={!valid} loading={create.isPending || update.isPending} onClick={submit}>{link ? 'Save link' : 'Add link'}</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
