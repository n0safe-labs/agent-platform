/** The harness template gallery: preview a ready-made harness and create it in the current scope. */
import { useEffect, useState } from 'react';
import { BookOpenIcon, PlusIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Notice, TextField, toast } from '@/components/app/kit';
import { keyFromName, names, str } from '@/lib/studio';
import { useDocumentActions, useDocuments } from './documents';
import { harnessApi } from './harness-tools';

interface TemplateEntry {
    id: string;
    name: string;
    description: string;
    phaseCount: number;
    tools: string[];
    variables: string[];
    spec: Record<string, unknown>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

function phasesOf(spec: Record<string, unknown>): Array<Record<string, unknown>> {
    return Array.isArray(spec.phases) ? spec.phases.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object') : [];
}

function TemplatePreview({ template }: { template: TemplateEntry }) {
    const phases = phasesOf(template.spec);
    const completion = template.spec.completion && typeof template.spec.completion === 'object' ? (template.spec.completion as Record<string, unknown>) : {};
    return (
        <div className="grid gap-3 text-xs">
            <p className="text-sm">{template.description}</p>
            <div className="grid gap-1">
                <p className="font-medium uppercase tracking-wide text-muted-foreground">Phases</p>
                {phases.map((phase) => (
                    <div key={str(phase.id)} className="grid gap-1 rounded-md border px-2 py-2">
                        <p className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium">{str(phase.id)}</span>
                            <Badge variant="secondary">{str(phase.role, 'custom')}</Badge>
                            {names(phase.requires).length ? <span className="text-muted-foreground">after {names(phase.requires).join(', ')}</span> : null}
                        </p>
                        <p className="text-muted-foreground">{str(phase.prompt)}</p>
                        <p className="text-muted-foreground">Tools: {names((phase.tools as Record<string, unknown> | undefined)?.allow).join(', ') || 'runtime defaults'}</p>
                    </div>
                ))}
            </div>
            <div className="grid gap-1">
                <p className="font-medium uppercase tracking-wide text-muted-foreground">Variables</p>
                <p>{template.variables.length ? template.variables.join(', ') : 'none'}</p>
            </div>
            <div className="grid gap-1">
                <p className="font-medium uppercase tracking-wide text-muted-foreground">Completion</p>
                <p>Phases: {names(completion.requirePhases).join(', ') || 'none'}</p>
                <p>Criteria: {names(completion.criteria).join('; ') || 'none'}</p>
            </div>
        </div>
    );
}

export function HarnessTemplateGallery({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const documents = useDocuments('harness', scope);
    const actions = useDocumentActions();
    const [templates, setTemplates] = useState<TemplateEntry[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [previewing, setPreviewing] = useState<TemplateEntry | null>(null);
    const [creating, setCreating] = useState<TemplateEntry | null>(null);
    const [key, setKey] = useState('');
    const taken = (documents.data?.documents ?? []).map((document) => document.key);

    useEffect(() => {
        let alive = true;
        setBusy(true);
        harnessApi
            .templates()
            .then((result) => {
                if (alive) setTemplates(result.templates as TemplateEntry[]);
            })
            .catch((failure: unknown) => {
                if (alive) setError(errorText(failure));
            })
            .finally(() => {
                if (alive) setBusy(false);
            });
        return () => {
            alive = false;
        };
    }, []);

    const openCreate = (template: TemplateEntry) => {
        setCreating(template);
        setKey(keyFromName(template.name, taken));
        setError('');
    };

    const create = async () => {
        if (!creating) return;
        const name = key.trim();
        if (!name) return;
        try {
            await actions.put.mutateAsync({ kind: 'harness', scope, key: name, data: { ...creating.spec, id: name } });
            toast.success(`Created ${name} from ${creating.name}`);
            setCreating(null);
        } catch (failure) {
            setError(errorText(failure));
        }
    };

    return (
        <section className="grid gap-2 rounded-md border p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><BookOpenIcon className="size-4" /> Template library</p>
            <p className="text-xs text-muted-foreground">Five harnesses with real phases, prompts and tools. Creating one copies it; the template itself never changes.</p>
            {error ? <Notice tone="err" title="Could not load the templates">{error}</Notice> : null}
            {busy && templates.length === 0 ? <p className="text-xs text-muted-foreground">Loading templates…</p> : null}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {templates.map((template) => (
                    <div key={template.id} className="grid content-start gap-1.5 rounded-md border p-3 text-xs">
                        <p className="text-sm font-medium">{template.name}</p>
                        <p className="text-muted-foreground">{template.description}</p>
                        <div className="flex flex-wrap gap-1">
                            <Badge variant="secondary">{template.phaseCount} phases</Badge>
                            <Badge variant="outline">{template.tools.length} tools</Badge>
                            {template.variables.length ? <Badge variant="outline">{template.variables.length} variables</Badge> : null}
                        </div>
                        <div className="flex flex-wrap gap-1 pt-1">
                            <Button type="button" size="sm" variant="ghost" onClick={() => setPreviewing(template)}>Preview</Button>
                            <Button type="button" size="sm" variant="outline" disabled={!canWrite} onClick={() => openCreate(template)}>
                                <PlusIcon /> Create
                            </Button>
                        </div>
                    </div>
                ))}
            </div>

            {previewing ? (
                <Dialog open onOpenChange={(open) => { if (!open) setPreviewing(null); }}>
                    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                        <DialogHeader>
                            <DialogTitle>{previewing.name}</DialogTitle>
                            <DialogDescription>Preview only; nothing is saved until you create it.</DialogDescription>
                        </DialogHeader>
                        <TemplatePreview template={previewing} />
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setPreviewing(null)}>Close</Button>
                            <Button type="button" disabled={!canWrite} onClick={() => { const template = previewing; setPreviewing(null); openCreate(template); }}>
                                <PlusIcon /> Create from this template
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}

            {creating ? (
                <Dialog open onOpenChange={(open) => { if (!open) setCreating(null); }}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>Create from {creating.name}</DialogTitle>
                            <DialogDescription>The template is copied into {scope} as a new harness document.</DialogDescription>
                        </DialogHeader>
                        <div className="grid gap-3">
                            <TextField label="Harness key" value={key} onChange={setKey} hint="Letters, digits, dots, dashes. An existing key is overwritten by the documents API, so pick a fresh one." />
                            {taken.includes(key.trim()) ? <Notice tone="warn" title="Key already in use">Creating will add a new version to that harness.</Notice> : null}
                            {error ? <Notice tone="err">{error}</Notice> : null}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setCreating(null)}>Cancel</Button>
                            <Button type="button" disabled={!canWrite || actions.put.isPending || !key.trim()} onClick={() => void create()}>
                                {actions.put.isPending ? 'Creating…' : 'Create harness'}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </section>
    );
}
