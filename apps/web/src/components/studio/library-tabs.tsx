import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BoxesIcon, HistoryIcon, PlayIcon, SaveIcon, ShieldAlertIcon, TagIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Field, ListSkeleton, Notice, SelectField, Stat, TextField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import {
    assignVariant,
    capabilityMatrix,
    keyFromName,
    linesOf,
    missingCapabilities,
    names,
    num,
    parseJsonObject,
    parseVariants,
    percentageTotal,
    prettyJson,
    str,
    STUDIO_KINDS,
    KIND_LABEL,
} from '@/lib/studio';
import type { StudioKind } from '@/lib/studio';
import type { DocumentView } from './documents';
import { useDocumentActions, useDocuments } from './documents';
import { DocumentGrid, EditorDialog, IssueList, JsonField, ResultBlock, VersionHistoryDialog } from './panels';
import { capabilities, harnessBucket, route } from './specs';

// --------------------------------------------------------------------------- templates
const TEMPLATE_KNOWN = ['name', 'description', 'tags', 'kind', 'payload'];

function templateTags(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : [];
}

function TemplateSummary({ data }: { data: Record<string, unknown> }) {
    const tags = templateTags(data.tags);
    const target = str(data.kind);
    return (
        <div className="grid gap-2">
            <p className="line-clamp-2">{str(data.description) || 'No description yet.'}</p>
            <div className="flex flex-wrap gap-1">
                {target ? <Badge variant="outline">Creates a {KIND_LABEL[target as StudioKind] ?? target}</Badge> : null}
                {tags.map((tag) => <Badge key={tag} variant="secondary"><TagIcon />{tag}</Badge>)}
            </div>
        </div>
    );
}

function TemplateEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const [name, setName] = useState(() => str(data.name, document.key));
    const [description, setDescription] = useState(() => str(data.description));
    const [tags, setTags] = useState(() => templateTags(data.tags).join(', '));
    const [kind, setKind] = useState(() => (STUDIO_KINDS.includes(str(data.kind) as StudioKind) ? str(data.kind) : 'template'));
    const [payload, setPayload] = useState(() => prettyJson(data.payload && typeof data.payload === 'object' ? data.payload : {}));
    const [problem, setProblem] = useState('');
    const [extra] = useState(() => Object.fromEntries(Object.entries(data).filter(([key]) => !TEMPLATE_KNOWN.includes(key))));

    const save = async () => {
        const parsed = parseJsonObject(payload);
        if (!parsed.ok) { setProblem(parsed.error); return; }
        const value = {
            ...extra,
            name: name.trim(),
            description: description.trim(),
            tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
            kind,
            payload: parsed.value,
        };
        try {
            await actions.put.mutateAsync({ kind: 'template', scope: document.scope, key: document.key, data: value });
            toast.success('Template saved as a new version');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the template');
        }
    };

    return (
        <EditorDialog
            title={`Template · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. A template packages a ready-made document.`}
            onSave={() => void save()}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void save()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : 'Save new version'}</Button>
                </>
            }
        >
            <div className="grid gap-4">
                {!canWrite ? <Notice tone="warn" title="Read-only">Saving a template needs an administrator.</Notice> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                    <TextField label="Name" value={name} onChange={setName} />
                    <SelectField label="Creates" value={kind} options={STUDIO_KINDS.map((entry) => ({ value: entry, label: KIND_LABEL[entry] }))} onChange={(value) => { if (value) setKind(value); }} />
                </div>
                <TextField label="Description" value={description} onChange={setDescription} />
                <TextField label="Tags" value={tags} onChange={setTags} hint="Comma-separated; they are how the gallery is searched." />
                <JsonField label="Payload" value={payload} onChange={setPayload} rows={10} error={problem} hint="The document data written when someone instantiates this template." />
            </div>
        </EditorDialog>
    );
}

function TemplateInstantiate({ document }: { document: DocumentView }) {
    const actions = useDocumentActions();
    const [busy, setBusy] = useState(false);
    const targetKind = STUDIO_KINDS.includes(str(document.data.kind) as StudioKind) ? (str(document.data.kind) as StudioKind) : 'template';
    return (
        <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
                setBusy(true);
                const payload = document.data.payload && typeof document.data.payload === 'object' && !Array.isArray(document.data.payload) ? (document.data.payload as Record<string, unknown>) : { name: str(document.data.name, document.key) };
                try {
                    const result = await actions.put.mutateAsync({ kind: targetKind, scope: document.scope, key: keyFromName(`${document.key}-copy`, []), data: { ...payload, name: str(payload.name ?? document.data.name, document.key) } });
                    toast.success(`Created ${result.document.key} as a ${KIND_LABEL[targetKind]}; it is under that tab`);
                } catch (error) {
                    toast.error(error instanceof Error ? error.message : 'Could not instantiate the template');
                } finally {
                    setBusy(false);
                }
            }}
        >
            <BoxesIcon /> Instantiate
        </Button>
    );
}

export function TemplatesTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const documents = useDocuments('template', scope);
    return (
        <>
            <DocumentGrid
                kind="template"
                scope={scope}
                canWrite={canWrite}
                icon={<TagIcon />}
                emptyTitle="No templates yet"
                emptyBody="A template is a named payload with tags: instantiate it to create the document it packages, or duplicate it to start a variant."
                createLabel="New template"
                summary={(document) => <TemplateSummary data={document.data} />}
                extraActions={(document) => <TemplateInstantiate document={document} />}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            {editing ? <TemplateEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {history ? (
                <VersionHistoryDialog address={{ kind: 'template', scope: history.scope, key: history.key }} current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data} canWrite={canWrite} onClose={() => setHistory(null)} />
            ) : null}
        </>
    );
}

// ------------------------------------------------------------------------------ A/B
function ExperimentSummary({ data }: { data: Record<string, unknown> }) {
    const variants = Array.isArray(data.variants) ? data.variants : [];
    const total = variants.reduce((sum, entry) => {
        const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        return sum + num(record.percent ?? record.percentage ?? record.weight);
    }, 0);
    return (
        <div className="grid gap-2">
            <p className="line-clamp-2">{str(data.description) || 'No description yet.'}</p>
            <div className="flex flex-wrap gap-1">
                <Badge variant={total === 100 ? 'success' : 'warning'}>{total}% allocated</Badge>
                {variants.map((entry, index) => {
                    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
                    const name = str(record.name ?? record.key, `variant-${index + 1}`);
                    return <Badge key={`${name}-${index}`} variant="secondary">{name} · {num(record.percent ?? record.percentage ?? record.weight)}%</Badge>;
                })}
            </div>
        </div>
    );
}

function ExperimentEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const [name, setName] = useState(() => str(data.name, document.key));
    const [description, setDescription] = useState(() => str(data.description));
    const [variantsText, setVariantsText] = useState(() => {
        const variants = Array.isArray(data.variants) ? data.variants : [];
        return variants
            .flatMap((entry, index) => {
                if (!entry || typeof entry !== 'object') return [];
                const record = entry as Record<string, unknown>;
                return [`${str(record.name ?? record.key, `variant-${index + 1}`)} = ${num(record.percent ?? record.percentage ?? record.weight)}`];
            })
            .join('\n');
    });
    const [subject, setSubject] = useState('job-0001');
    const [routed, setRouted] = useState<unknown>(undefined);
    const [extra] = useState(() => Object.fromEntries(Object.entries(data).filter(([key]) => !['name', 'description', 'variants'].includes(key))));

    const variants = parseVariants(variantsText);
    const total = percentageTotal(variants);
    const assignment = assignVariant(subject, variants);
    const build = () => ({ ...extra, name: name.trim(), description: description.trim(), variants });

    const save = async () => {
        if (total !== 100) { toast.error('The percentages must add up to 100'); return; }
        try {
            await actions.put.mutateAsync({ kind: 'experiment', scope: document.scope, key: document.key, data: build() });
            toast.success('Experiment saved as a new version');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the experiment');
        }
    };

    return (
        <EditorDialog
            title={`Experiment · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. Assignment is deterministic, so the same subject always sees the same variant.`}
            onSave={() => void save()}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void save()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : 'Save new version'}</Button>
                </>
            }
        >
            <div className="grid gap-4">
                {!canWrite ? <Notice tone="warn" title="Read-only">Saving an experiment needs an administrator.</Notice> : null}
                <TextField label="Name" value={name} onChange={setName} />
                <TextField label="Description" value={description} onChange={setDescription} />
                <Field label="Variants" hint="One per line: variant-name = percent. The percentages must add up to 100.">
                    <textarea
                        value={variantsText}
                        rows={5}
                        spellCheck={false}
                        aria-label="Variants"
                        className="w-full resize-y rounded-md border bg-input/20 px-2.5 py-2 font-mono text-xs outline-none focus-visible:ring-2"
                        onChange={(event) => setVariantsText(event.target.value)}
                    />
                </Field>
                <Notice tone={total === 100 ? 'ok' : 'warn'} title={`${total}% allocated`}>
                    {total === 100 ? 'Every subject falls into exactly one variant.' : total > 100 ? 'More than 100%: the last variants can never be reached.' : `${100 - total}% of subjects would not be assigned.`}
                </Notice>
                <section className="grid gap-2 rounded-md border p-3">
                    <p className="text-sm font-medium">Assignment preview</p>
                    <TextField label="Subject" value={subject} onChange={setSubject} hint="An account id, job id or convar key: anything stable." />
                    {assignment ? (
                        <p className="text-sm">Bucket <strong>{harnessBucket(subject)}</strong> of 100 → <Badge>{assignment.name}</Badge> <span className="text-muted-foreground">(studio preview, any number of variants)</span></p>
                    ) : (
                        <p className="text-sm text-muted-foreground">Add up the percentages to 100 to preview the assignment.</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={variants.length < 2}
                            onClick={() => {
                                // The library router is binary: variant b's share is the split point.
                                const share = variants[1]?.percent ?? 0;
                                const picked = route(subject, share);
                                const chosen = picked === 'b' ? variants[1] : variants[0];
                                setRouted({ via: 'routeHarness', percentageToB: share, bucket: harnessBucket(subject), variant: picked, name: chosen?.name ?? null });
                            }}
                        >
                            <PlayIcon /> Ask the harness router
                        </Button>
                    </div>
                    <ResultBlock label="Router result" value={routed} />
                </section>
            </div>
        </EditorDialog>
    );
}

export function ExperimentsTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const documents = useDocuments('experiment', scope);
    return (
        <>
            <DocumentGrid
                kind="experiment"
                scope={scope}
                canWrite={canWrite}
                icon={<PlayIcon />}
                emptyTitle="No experiments yet"
                emptyBody="An experiment splits traffic between variants by percentage. The preview shows the deterministic bucket a subject lands in before anyone is exposed."
                createLabel="New experiment"
                summary={(document) => <ExperimentSummary data={document.data} />}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            {editing ? <ExperimentEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {history ? (
                <VersionHistoryDialog address={{ kind: 'experiment', scope: history.scope, key: history.key }} current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data} canWrite={canWrite} onClose={() => setHistory(null)} />
            ) : null}
        </>
    );
}

// -------------------------------------------------------------------- capability matrix
export function CapabilitiesTab({ scope }: { scope: string }) {
    const harnesses = useDocuments('harness', scope);
    const runtime = useQuery(orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }));
    const [selected, setSelected] = useState<string[]>([]);
    const [libraryCheck, setLibraryCheck] = useState<unknown>(undefined);
    const [checkProblem, setCheckProblem] = useState('');
    const list = harnesses.data?.documents ?? [];
    const picked = list.filter((document) => selected.includes(document.key));
    const required = [...new Set(picked.flatMap((document) => names(document.data.requiredCapabilities ?? document.data.capabilities)))];
    const checks = picked.map((document) => ({ designer: document, checks: capabilityMatrix(names(document.data.requiredCapabilities ?? document.data.capabilities), runtime.data as unknown as Record<string, unknown> | undefined) }));
    const missing = picked.flatMap((document) => missingCapabilities(capabilityMatrix(names(document.data.requiredCapabilities ?? document.data.capabilities), runtime.data as unknown as Record<string, unknown> | undefined)).map((check) => ({ ...check, document: document.key })));

    return (
        <div className="grid gap-4">
            <Notice tone="info" title="What can this runtime actually do?">
                Pick the harnesses to compare. Each required capability is checked against the worker runtime&apos;s own flags; every false flag is listed with the reason the runtime gave.
            </Notice>
            {harnesses.isLoading ? <ListSkeleton rows={3} /> : harnesses.isError ? (
                <Notice tone="err" title="Could not load the harnesses">{harnesses.error.message}</Notice>
            ) : !list.length ? (
                <Notice tone="warn" title="No harnesses in this scope">Create a harness in the Harnesses tab first; its required capabilities are what this matrix checks.</Notice>
            ) : (
                <>
                    <Field label="Harnesses" hint="Select one or more.">
                        <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
                            {list.map((document) => (
                                <label key={document.key} className="flex items-center gap-2 text-sm">
                                    <input
                                        type="checkbox"
                                        checked={selected.includes(document.key)}
                                        onChange={(event) => setSelected((current) => event.target.checked ? [...current, document.key] : current.filter((key) => key !== document.key))}
                                    />
                                    <span className="break-all">{document.key}</span>
                                </label>
                            ))}
                        </div>
                    </Field>
                    {!picked.length ? <p className="text-sm text-muted-foreground">Select at least one harness.</p> : runtime.isLoading ? <ListSkeleton rows={2} /> : runtime.isError ? (
                        <Notice tone="err" title="Could not read the runtime">{runtime.error.message}</Notice>
                    ) : (
                        <>
                            <div className="grid gap-2 sm:grid-cols-3">
                                <Stat label="Required" value={required.length} />
                                <Stat label="Missing" value={missing.length} tone={missing.length ? 'err' : 'ok'} />
                                <Stat label="Runtime" value={str((runtime.data as unknown as Record<string, unknown> | undefined)?.runtime, 'unknown')} />
                            </div>
                            <div className="overflow-x-auto rounded-md border">
                                <table className="w-full text-left text-sm">
                                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                                        <tr>
                                            <th className="px-3 py-2 font-medium">Capability</th>
                                            {picked.map((document) => <th key={document.key} className="px-3 py-2 font-medium break-all">{document.key}</th>)}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {required.map((capability) => (
                                            <tr key={capability} className="border-t">
                                                <td className="px-3 py-2 font-mono text-xs">{capability}</td>
                                                {picked.map((document) => {
                                                    const check = checks.find((entry) => entry.designer.key === document.key)?.checks.find((entry) => entry.capability === capability);
                                                    return (
                                                        <td key={document.key} className="px-3 py-2">
                                                            {check?.available ? <Badge variant="success">available</Badge> : <Badge variant="destructive">missing</Badge>}
                                                            {!check?.available && check?.reason ? <span className="mt-1 block text-xs text-muted-foreground">{check.reason}</span> : null}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {missing.length ? (
                                <Notice tone="err" title="Missing capabilities">
                                    {missing.map((check) => <span key={`${check.document}-${check.capability}`} className="block">{check.document} needs <code>{check.capability}</code>{check.reason ? ` — ${check.reason}` : ''}</span>)}
                                </Notice>
                            ) : <Notice tone="ok" title="Every requirement is met">The runtime reports every capability these harnesses need.</Notice>}
                            <div className="flex flex-wrap items-center gap-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                        try {
                                            setCheckProblem('');
                                            const record = (runtime.data ?? {}) as Record<string, unknown>;
                                            setLibraryCheck(capabilities(required, {
                                                name: str(record.runtime, 'runtime'),
                                                version: '1.0.0',
                                                features: Object.entries(record).filter(([, value]) => value === true).map(([key]) => key),
                                                tools: [],
                                                providers: [],
                                            }));
                                        } catch (error) {
                                            setCheckProblem(error instanceof Error ? error.message : 'The capability check failed');
                                        }
                                    }}
                                >
                                    <ShieldAlertIcon /> Check with the library
                                </Button>
                                {checkProblem ? <span className="text-xs text-destructive">{checkProblem}</span> : null}
                            </div>
                            {libraryCheck !== undefined ? <ResultBlock label="Library check" value={libraryCheck} /> : null}
                        </>
                    )}
                </>
            )}
        </div>
    );
}
