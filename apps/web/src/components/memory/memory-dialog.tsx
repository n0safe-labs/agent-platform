import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { useKnowledgeProjects } from '@/components/knowledge/source-dialog';
import { invalidateRouters, orpc } from '@/lib/api';
import {
    MEMORY_KINDS,
    memoryKindLabel,
    repositoryScopeOf,
    scopeParts,
    type MemoryKind,
    type MemoryRecord,
    type ScopeKind,
} from '@/lib/memory';

const SCOPE_TYPES: Array<{ value: ScopeKind; label: string }> = [
    { value: 'global', label: 'Organisation: every project' },
    { value: 'project', label: 'One project' },
    { value: 'repository', label: 'One repository' },
];

const KIND_OPTIONS = MEMORY_KINDS.map((kind) => ({ value: kind, label: memoryKindLabel(kind) }));

function parseTags(text: string): string[] {
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const raw of text.split(/[,\n]/)) {
        const tag = raw.trim();
        if (!tag || seen.has(tag.toLowerCase())) continue;
        seen.add(tag.toLowerCase());
        tags.push(tag.slice(0, 40));
        if (tags.length === 6) break;
    }
    return tags;
}

/** Add a memory, or edit one: the same form, with the scope kept explicit so a project rule is not silently made global. */
export function MemoryDialog({ memory, onClose }: { memory: MemoryRecord | null; onClose: () => void }) {
    const queryClient = useQueryClient();
    const projects = useKnowledgeProjects();
    const initial = memory ? scopeParts(memory.scope) : null;
    const initialKind = initial?.kind ?? 'global';
    const [scopeType, setScopeType] = useState<ScopeKind>(initialKind);
    const [project, setProject] = useState(initialKind === 'project' && memory ? memory.scope : '');
    const [repositoryPlatform, setRepositoryPlatform] = useState(initialKind === 'repository' ? (initial?.platform ?? '') : '');
    const [repository, setRepository] = useState(initialKind === 'repository' ? (initial?.name ?? '') : '');
    const [kind, setKind] = useState<MemoryKind>((memory?.kind as MemoryKind | undefined) ?? 'fact');
    const [title, setTitle] = useState(memory?.title ?? '');
    const [body, setBody] = useState(memory?.body ?? '');
    const [tags, setTags] = useState(memory?.tags.join(', ') ?? '');
    const [pinned, setPinned] = useState(memory?.pinned ?? false);

    const scope = scopeType === 'global' ? 'global' : scopeType === 'project' ? project : repository.trim() && repositoryPlatform ? repositoryScopeOf(repositoryPlatform, repository.trim()) : '';
    const missingScope = scopeType === 'project' ? !project : scopeType === 'repository' ? !repository.trim() || !repositoryPlatform : false;
    const valid = Boolean(scope) && !missingScope && title.trim().length > 0 && body.trim().length > 0;
    const done = () => {
        void invalidateRouters(queryClient, 'orchestrator');
        onClose();
    };
    const fail = (error: Error) => toast.error(error.message);
    const create = useMutation(orpc.orchestrator.createMemory.mutationOptions({ onSuccess: () => { toast.success('Memory added'); done(); }, onError: fail }));
    const update = useMutation(orpc.orchestrator.updateMemory.mutationOptions({ onSuccess: () => { toast.success('Memory saved'); done(); }, onError: fail }));
    const save = () => {
        const input = { scope, kind, title: title.trim(), body: body.trim(), tags: parseTags(tags), pinned };
        if (memory) update.mutate({ id: memory.id, ...input });
        else create.mutate(input);
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{memory ? 'Edit memory' : 'Add a memory'}</DialogTitle>
                    <DialogDescription>
                        A short rule, decision or trap that later runs should know. The scope decides who is offered it: everyone, one project, or one repository.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                        <SelectField label="Scope" value={scopeType} options={SCOPE_TYPES} onChange={(next) => setScopeType(next === '' ? 'global' : next)} />
                        <SelectField label="Kind" value={kind} options={KIND_OPTIONS} onChange={(next) => setKind(next === '' ? 'fact' : next)} />
                    </div>
                    {scopeType === 'project' ? (
                        projects.length ? (
                            <SelectField
                                label="Project"
                                value={project}
                                options={projects}
                                placeholder="Choose a project"
                                onChange={(next) => setProject(next === '' ? '' : String(next))}
                                hint={missingScope ? 'Choose the project this memory belongs to.' : 'Stored as the platform and project the work comes from.'}
                            />
                        ) : (
                            <TextField label="Project scope" value={project} onChange={setProject} placeholder="github:acme/web" hint="No project was found; type the scope as platform:project." />
                        )
                    ) : null}
                    {scopeType === 'repository' ? (
                        <div className="grid gap-4 sm:grid-cols-2">
                            <TextField label="Platform" value={repositoryPlatform} onChange={setRepositoryPlatform} placeholder="github" hint="The code platform's id, e.g. github or gitlab." />
                            <TextField label="Repository" value={repository} onChange={setRepository} placeholder="acme/web" hint={missingScope ? 'Type a platform and owner/name.' : `Stored as repo:${repositoryPlatform}:${repository.trim()}.`} />
                        </div>
                    ) : null}
                    <div className="rounded-md bg-muted/40 px-3 py-2 text-xs">
                        Stored scope: <code className="break-all">{scope || 'not set yet'}</code>
                    </div>
                    <TextField label="Title" value={title} onChange={setTitle} maxLength={120} placeholder="Staging deploys use make deploy" hint={`${title.length} / 120 characters.`} />
                    <Field label="Memory" htmlFor="memory-body" hint={`${body.length} / 1,500 characters. Prefer the rule and its reason.`}>
                        <Textarea id="memory-body" rows={5} maxLength={1500} value={body} onChange={(event) => setBody(event.target.value)} placeholder={'Run make deploy ENV=staging. The production pipeline is separate and must not be reused for tests.'} />
                    </Field>
                    <TextField label="Tags (optional)" value={tags} onChange={setTags} maxLength={280} placeholder="deploy, staging, make" hint="Up to 6, separated by commas." />
                    <SwitchField checked={pinned} onChange={setPinned} label="Pinned" hint="Pinned memories are offered first to a matching run." />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton disabled={!valid} loading={create.isPending || update.isPending} onClick={save}>{memory ? 'Save' : 'Add memory'}</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
