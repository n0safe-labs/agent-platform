/** The pieces every studio tab shares: document cards, create/editor dialogs, JSON fields, issues and version history. */
import { useId, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { CheckIcon, CopyIcon, HistoryIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, Notice, StatusBadge, TextField, toast } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { diffJson, isDocumentKey, keyFromName, normalizeIssues, prettyJson, summarizeDiff, versionsNewestFirst } from '@/lib/studio';
import type { JsonChange, StudioKind } from '@/lib/studio';
import { useDocumentActions, useDocumentVersions, useDocuments, type DocumentAddress, type DocumentView } from './documents';

// ------------------------------------------------------------------------- JSON field
export function JsonField({ value, onChange, error, rows = 14, label, hint }: { value: string; onChange: (value: string) => void; error?: string; rows?: number; label?: ReactNode; hint?: ReactNode }) {
    const id = useId();
    return (
        <Field label={label} hint={hint} error={error} htmlFor={id}>
            <Textarea
                id={id}
                value={value}
                rows={rows}
                spellCheck={false}
                aria-invalid={error ? true : undefined}
                className="max-h-[50vh] min-h-40 resize-y font-mono text-xs leading-relaxed"
                onChange={(event) => onChange(event.target.value)}
            />
        </Field>
    );
}

export function formatNow(value: unknown): string {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}

// ---------------------------------------------------------------------------- issues
export function IssueList({ result, empty = 'No problems found.' }: { result: unknown; empty?: string }) {
    const issues = normalizeIssues(result);
    if (!issues.length) return <Notice tone="ok" title="Valid">{empty}</Notice>;
    return (
        <ul className="grid gap-1.5" aria-label="Validation results">
            {issues.map((issue, index) => (
                <li key={`${issue.path ?? ''}-${index}`} className="flex flex-wrap items-baseline gap-2 rounded-md border px-3 py-2 text-sm">
                    <StatusBadge tone={issue.level === 'error' ? 'err' : issue.level === 'warning' ? 'warn' : 'info'}>{issue.level === 'error' ? 'Error' : issue.level === 'warning' ? 'Warning' : 'Note'}</StatusBadge>
                    {issue.path ? <code className="text-xs text-muted-foreground">{issue.path}</code> : null}
                    <span className="min-w-0 break-words">{issue.message}</span>
                </li>
            ))}
        </ul>
    );
}

export function ResultBlock({ label, value }: { label: string; value: unknown }) {
    if (value === undefined || value === null) return null;
    return (
        <div className="grid gap-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
            <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{prettyJson(value)}</pre>
        </div>
    );
}

// ------------------------------------------------------------------------ version diff
export function DiffTable({ changes }: { changes: readonly JsonChange[] }) {
    if (!changes.length) return <p className="text-sm text-muted-foreground">The two versions are identical.</p>;
    return (
        <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-left text-xs">
                <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                        <th className="px-2 py-1.5 font-medium">Field</th>
                        <th className="px-2 py-1.5 font-medium">Before</th>
                        <th className="px-2 py-1.5 font-medium">After</th>
                    </tr>
                </thead>
                <tbody>
                    {changes.map((change) => (
                        <tr key={change.path} className="border-t align-top">
                            <td className="px-2 py-1.5">
                                <code className="break-all">{change.path || '(root)'}</code>
                            </td>
                            <td className="max-w-[22ch] px-2 py-1.5">
                                <span className={change.kind === 'added' ? 'text-muted-foreground' : 'text-destructive'}>{change.kind === 'added' ? '—' : formatNow(change.before)}</span>
                            </td>
                            <td className="max-w-[22ch] px-2 py-1.5">
                                <span className={change.kind === 'removed' ? 'text-muted-foreground line-through' : 'text-success'}>{change.kind === 'removed' ? '—' : formatNow(change.after)}</span>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">
                {(() => {
                    const summary = summarizeDiff(changes);
                    return `${summary.added} added · ${summary.changed} changed · ${summary.removed} removed`;
                })()}
            </p>
        </div>
    );
}

// -------------------------------------------------------------------- version history
export function VersionHistoryDialog({ address, current, canWrite, onClose }: { address: DocumentAddress; current?: Record<string, unknown>; canWrite: boolean; onClose: () => void }) {
    const versions = useDocumentVersions(address);
    const actions = useDocumentActions();
    const [compare, setCompare] = useState<number | null>(null);
    const list = versionsNewestFirst(versions.data?.documents ?? []);
    const picked = list.find((document) => document.version === compare);
    const changes = picked && current ? diffJson(picked.data, current) : [];

    const restore = async (document: DocumentView) => {
        try {
            await actions.put.mutateAsync({ kind: address.kind, scope: address.scope, key: address.key, data: document.data });
            toast.success(`Version ${document.version} restored as a new version`);
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not restore this version');
        }
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Version history</DialogTitle>
                    <DialogDescription>
                        <code>{address.key}</code> in {address.scope}. Restoring keeps the history: the old data is written as a new version.
                    </DialogDescription>
                </DialogHeader>
                {versions.isLoading ? <ListSkeleton rows={3} /> : versions.isError ? (
                    <Notice tone="err" title="Could not load the history">{versions.error.message}</Notice>
                ) : !list.length ? (
                    <EmptyState icon={<HistoryIcon />} title="No versions">This document has not been saved yet.</EmptyState>
                ) : (
                    <div className="grid gap-3">
                        <ul className="grid gap-2">
                            {list.map((document, index) => (
                                <li key={document.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                    <Badge variant={index === 0 ? 'default' : 'secondary'}>v{document.version}</Badge>
                                    {index === 0 ? <span className="text-xs text-muted-foreground">current</span> : null}
                                    <span className="text-xs text-muted-foreground" title={new Date(document.createdAt).toLocaleString()}>
                                        {relativeTime(document.createdAt)} · {document.createdBy ?? 'unknown'}
                                    </span>
                                    <span className="ml-auto flex gap-1">
                                        <Button size="sm" variant={compare === document.version ? 'default' : 'outline'} onClick={() => setCompare(compare === document.version ? null : document.version)}>
                                            Diff
                                        </Button>
                                        {canWrite && index !== 0 ? (
                                            <Button size="sm" variant="outline" disabled={actions.put.isPending} onClick={() => void restore(document)}>
                                                Restore
                                            </Button>
                                        ) : null}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        {picked ? (
                            <section className="grid gap-2">
                                <p className="text-sm font-medium">What changed from v{picked.version} to the current version</p>
                                <DiffTable changes={changes} />
                            </section>
                        ) : null}
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

// ------------------------------------------------------------------------ create dialog
export function CreateDocumentDialog({ title, description, scope, taken, pending, onCreate, onClose }: {
    title: string;
    description?: string;
    scope: string;
    taken: readonly string[];
    pending?: boolean;
    onCreate: (input: { key: string; name: string }) => Promise<unknown> | unknown;
    onClose: () => void;
}) {
    const [name, setName] = useState('');
    const [key, setKey] = useState('');
    const [keyEdited, setKeyEdited] = useState(false);
    const [error, setError] = useState('');
    const effectiveKey = keyEdited ? key : keyFromName(name, taken);
    const keyProblem = !effectiveKey ? '' : !isDocumentKey(effectiveKey) ? 'Use letters, numbers, ".", "-" or "_", starting with a letter or number.' : taken.includes(effectiveKey) ? 'That key is already used in this scope.' : '';
    const problem = name.trim().length < 2 ? 'Give it a name.' : keyProblem;
    const submit = async () => {
        if (problem) { setError(problem); return; }
        setError('');
        try {
            await onCreate({ key: effectiveKey, name: name.trim() });
            onClose();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'Could not create it');
        }
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {description ? <DialogDescription>{description}</DialogDescription> : null}
                </DialogHeader>
                <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
                    <TextField label="Name" value={name} autoFocus placeholder="Security review" onChange={(value) => { setName(value); if (!keyEdited) setKey(keyFromName(value, taken)); }} />
                    <TextField
                        label="Key"
                        value={effectiveKey}
                        hint={`Stored in ${scope}. The key is the document's stable name; versions live under it.`}
                        onChange={(value) => { setKeyEdited(true); setKey(value); }}
                    />
                    {keyProblem ? <p className="text-xs text-destructive" role="alert">{keyProblem}</p> : null}
                    {error ? <Notice tone="err">{error}</Notice> : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={Boolean(problem) || pending}>{pending ? 'Creating…' : 'Create'}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

// ------------------------------------------------------------------------ editor shell
export function EditorDialog({ title, description, children, footer, onSave, onClose }: {
    title: ReactNode;
    description?: ReactNode;
    children: ReactNode;
    footer?: ReactNode;
    onSave?: () => void;
    onClose: () => void;
}) {
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!onSave) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            onSave();
        }
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="sm:max-w-3xl" onKeyDown={onKeyDown}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {description ? <DialogDescription>{description}</DialogDescription> : null}
                </DialogHeader>
                {children}
                {footer ? <DialogFooter className="flex-wrap">{footer}</DialogFooter> : null}
            </DialogContent>
        </Dialog>
    );
}

// --------------------------------------------------------------------------- document list
export function DocumentGrid({ kind, scope, canWrite, icon, emptyTitle, emptyBody, createLabel, createData, createDisabled, createDisabledReason, summary, extraActions, onOpen, onHistory, onCreated }: {
    kind: StudioKind;
    scope: string;
    canWrite: boolean;
    icon?: ReactNode;
    emptyTitle: string;
    emptyBody: string;
    createLabel: string;
    createData?: Record<string, unknown>;
    createDisabled?: boolean;
    createDisabledReason?: string;
    summary?: (document: DocumentView) => ReactNode;
    extraActions?: (document: DocumentView) => ReactNode;
    onOpen: (document: DocumentView) => void;
    onHistory: (document: DocumentView) => void;
    onCreated?: (document: DocumentView) => void;
}) {
    const documents = useDocuments(kind, scope);
    const actions = useDocumentActions();
    const [creating, setCreating] = useState(false);
    const list = documents.data?.documents ?? [];
    const taken = list.map((document) => document.key);

    const duplicate = async (document: DocumentView) => {
        const key = keyFromName(`${document.key}-copy`, taken);
        try {
            const result = await actions.put.mutateAsync({ kind: document.kind, scope: document.scope, key, data: document.data });
            toast.success(`Copied to ${key}`);
            onCreated?.(result.document);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not copy it');
        }
    };
    const remove = async (document: DocumentView) => {
        try {
            await actions.remove.mutateAsync({ kind: document.kind, scope: document.scope, key: document.key });
            toast.success(`Deleted ${document.key}`);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not delete it');
        }
    };

    return (
        <div className="grid gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{scope === 'global' ? 'Organisation-wide' : scope}</p>
                <Button size="sm" disabled={!canWrite || createDisabled} title={!canWrite ? 'Read-only access' : createDisabledReason} onClick={() => setCreating(true)}>
                    <PlusIcon /> {createLabel}
                </Button>
            </div>
            {documents.isLoading ? <ListSkeleton rows={3} /> : documents.isError ? (
                <Notice tone="err" title={`Could not load ${kind} documents`}>
                    <span className="block">{documents.error.message}</span>
                    <Button size="sm" variant="outline" className="mt-2" onClick={() => void documents.refetch()}>Retry</Button>
                </Notice>
            ) : !list.length ? (
                <EmptyState icon={icon} title={emptyTitle} action={canWrite && !createDisabled ? <Button variant="outline" onClick={() => setCreating(true)}><PlusIcon /> {createLabel}</Button> : undefined}>
                    {emptyBody}
                </EmptyState>
            ) : (
                <div className="grid gap-3 md:grid-cols-2">
                    {list.map((document) => (
                        <Card key={document.id} className="flex flex-col">
                            <CardHeader>
                                <div className="flex flex-wrap items-center gap-2">
                                    <CardTitle className="text-base break-all">{document.key}</CardTitle>
                                    <Badge variant="secondary">v{document.version}</Badge>
                                </div>
                                <CardDescription>
                                    Updated {relativeTime(document.updatedAt)} by {document.createdBy ?? 'unknown'}
                                </CardDescription>
                            </CardHeader>
                            {summary ? <CardContent className="min-w-0 text-sm text-muted-foreground">{summary(document)}</CardContent> : null}
                            <CardContent className="mt-auto flex flex-wrap gap-1 pt-0">
                                <Button size="sm" variant="outline" onClick={() => onOpen(document)}>Open</Button>
                                {extraActions?.(document)}
                                <Button size="sm" variant="ghost" onClick={() => onHistory(document)}><HistoryIcon /> History</Button>
                                <Button size="sm" variant="ghost" disabled={!canWrite || actions.put.isPending} onClick={() => void duplicate(document)}><CopyIcon /> Duplicate</Button>
                                {canWrite ? (
                                    <ConfirmDialog title={`Delete ${document.key}?`} description="Every version is removed. This cannot be undone." confirmLabel="Delete" destructive onConfirm={() => void remove(document)}>
                                        <Button size="sm" variant="ghost" className="text-destructive" disabled={actions.remove.isPending}><Trash2Icon /> Delete</Button>
                                    </ConfirmDialog>
                                ) : null}
                            </CardContent>
                        </Card>
                    ))}
                </div>
            )}
            {creating ? (
                <CreateDocumentDialog
                    title={createLabel}
                    scope={scope}
                    taken={taken}
                    pending={actions.put.isPending}
                    onClose={() => setCreating(false)}
                    onCreate={async ({ key, name }) => {
                        const result = await actions.put.mutateAsync({ kind, scope, key, data: { ...createData, name } });
                        toast.success(`Created ${key}`);
                        onCreated?.(result.document);
                        onOpen(result.document);
                    }}
                />
            ) : null}
        </div>
    );
}

export function CopiedButton({ text, label = 'Copy' }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            toast.error('The clipboard is blocked; select the text instead.');
        }
    };
    return (
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
            {copied ? <CheckIcon /> : <CopyIcon />} {copied ? 'Copied' : label}
        </Button>
    );
}
