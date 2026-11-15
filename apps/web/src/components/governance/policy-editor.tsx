import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileCode2Icon, RotateCcwIcon, SaveIcon } from 'lucide-react';
import type { DocumentView } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, StatusBadge, toast } from '@/components/app/kit';
import { DiffView } from '@/components/governance/diff-view';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import {
    POLICY_KIND,
    POLICY_SCOPE,
    checkPolicySource,
    diffLines,
    policyData,
    policySourceFrom,
} from '@/lib/governance';

const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const STARTER = `version: 1
name: Baseline
description: Who may do what, written down. Not enforced by the runtime yet.
rules:
  - id: agents-read
    effect: allow
    actions:
      - repo.read
    roles:
      - code_reviewer
  - id: people-write
    effect: allow
    actions: [repo.write, policy.write]
    subjects: [admin]
`;

export function PolicyEditor({ canWrite }: { canWrite: boolean }) {
    const queryClient = useQueryClient();
    const documents = useQuery(orpc.documents.list.queryOptions({ input: { kind: POLICY_KIND, scope: POLICY_SCOPE } }));
    const [key, setKey] = useState('');
    const [text, setText] = useState(STARTER);
    const [selected, setSelected] = useState<string | null>(null);
    const [compareVersion, setCompareVersion] = useState<DocumentView | null>(null);
    const [showProblems, setShowProblems] = useState(true);

    const list = documents.data?.documents ?? [];
    const current = selected ? list.find((document) => document.key === selected) ?? null : null;
    const versions = useQuery({
        ...orpc.documents.versions.queryOptions({ input: { kind: POLICY_KIND, scope: POLICY_SCOPE, key: selected ?? 'placeholder' } }),
        enabled: selected !== null,
    });

    const check = useMemo(() => checkPolicySource(text), [text]);
    const keyValid = key.trim().length > 0 && key.trim().length <= 120 && KEY_PATTERN.test(key.trim());
    const dirty = current ? policySourceFrom(current) !== text : text.trim().length > 0;
    const bytes = useMemo(() => new TextEncoder().encode(text).length, [text]);

    const save = useMutation(orpc.documents.put.mutationOptions({
        onSuccess: (result) => {
            toast.success(`Saved policy “${result.document.key}” v${result.document.version}`);
            setSelected(result.document.key);
            setKey(result.document.key);
            setText(policySourceFrom(result.document));
            setCompareVersion(null);
            void invalidateRouters(queryClient, 'documents');
        },
        onError: (error) => toast.error(error.message),
    }));

    const load = (document: DocumentView) => {
        setSelected(document.key);
        setKey(document.key);
        setText(policySourceFrom(document));
        setCompareVersion(null);
    };

    const saveVersion = () => {
        if (!keyValid || check.errors.length || !canWrite) return;
        save.mutate({ kind: POLICY_KIND, scope: POLICY_SCOPE, key: key.trim(), data: policyData(text) });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><FileCode2Icon className="size-4" /> Policy as code</CardTitle>
                <CardDescription>
                    JSON or the supported YAML subset. Every save appends an immutable version; diff and rollback never rewrite history.
                    These documents are stored and reviewed here but are not enforced by the job runtime yet.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
                {documents.isLoading ? <ListSkeleton rows={2} /> : null}
                {documents.isError ? <Notice tone="err" title="Could not read policy documents">{documents.error instanceof Error ? documents.error.message : 'Try again in a moment.'}</Notice> : null}

                <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
                    <div className="grid gap-3">
                        <div className="flex flex-wrap items-end gap-2">
                            <Field label="Document key" hint="Lowercase or dotted names. Each key has its own version history." className="min-w-52 flex-1">
                                <Input value={key} placeholder="baseline" maxLength={120} onChange={(event) => { setKey(event.target.value); setSelected(null); }} aria-invalid={!keyValid && key.length > 0} />
                            </Field>
                            <div className="flex items-center gap-2 pb-6 text-xs text-muted-foreground">
                                <StatusBadge tone={check.format === 'json' ? 'info' : 'plain'}>{check.format.toUpperCase()}</StatusBadge>
                                <span>{bytes.toLocaleString()} bytes</span>
                                {current ? <Badge variant="secondary">v{current.version}</Badge> : <span>new</span>}
                            </div>
                        </div>

                        <Field
                            label="Definition"
                            hint={keyValid ? undefined : 'Use letters, numbers, ".", "-" or "_"; the first character must be a letter or number.'}
                            error={key.length > 0 && !keyValid ? 'That key is not valid.' : undefined}
                        >
                            <Textarea
                                rows={18}
                                spellCheck={false}
                                className="min-h-80 font-mono text-xs leading-relaxed"
                                value={text}
                                onChange={(event) => setText(event.target.value)}
                                aria-label="Policy source"
                            />
                        </Field>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap gap-2">
                                <StatusBadge tone={check.errors.length ? 'err' : 'ok'}>{check.errors.length ? `${check.errors.length} problem${check.errors.length === 1 ? '' : 's'}` : 'Valid'}</StatusBadge>
                                {check.warnings.length ? <StatusBadge tone="warn">{check.warnings.length} warning{check.warnings.length === 1 ? '' : 's'}</StatusBadge> : null}
                                {dirty ? <StatusBadge tone="warn">Unsaved</StatusBadge> : null}
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="outline" onClick={() => setShowProblems((value) => !value)}>{showProblems ? 'Hide problems' : 'Show problems'}</Button>
                                <LoadingButton disabled={!canWrite || !keyValid || check.errors.length > 0} loading={save.isPending} onClick={saveVersion}>
                                    <SaveIcon /> {current ? 'Save as new version' : 'Create policy'}
                                </LoadingButton>
                            </div>
                        </div>

                        {!canWrite ? <Notice tone="info">You can read and diff policies; only an administrator can save a version.</Notice> : null}

                        {showProblems && check.errors.length ? (
                            <Notice tone="err" title="Fix these before saving">
                                <ul className="list-disc pl-4">
                                    {check.errors.map((error) => <li key={error}>{error}</li>)}
                                </ul>
                            </Notice>
                        ) : null}
                        {showProblems && check.warnings.length ? (
                            <Notice tone="warn" title="Accepted, but check">
                                <ul className="list-disc pl-4">
                                    {check.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                                </ul>
                            </Notice>
                        ) : null}
                    </div>

                    <div className="grid content-start gap-3">
                        <div className="grid gap-1">
                            <h3 className="text-sm font-medium">Saved policies</h3>
                            {!list.length ? (
                                <p className="text-xs text-muted-foreground">None yet. The starter on the left saves under the key above.</p>
                            ) : (
                                <ul className="grid gap-1">
                                    {list.map((document) => (
                                        <li key={document.key}>
                                            <button
                                                type="button"
                                                onClick={() => load(document)}
                                                className={`w-full rounded-md border px-3 py-2 text-left text-sm hover:bg-muted ${selected === document.key ? 'bg-muted font-medium' : ''}`}
                                            >
                                                <span className="flex items-center justify-between gap-2">
                                                    <span className="truncate font-mono text-xs">{document.key}</span>
                                                    <Badge variant="secondary">v{document.version}</Badge>
                                                </span>
                                                <span className="text-xs text-muted-foreground">{document.createdBy ?? 'unknown'} · {relativeTime(document.createdAt)}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>

                        <div className="grid gap-2 border-t pt-3">
                            <h3 className="text-sm font-medium">Version history</h3>
                            {!selected ? <p className="text-xs text-muted-foreground">Pick a saved policy to see its versions.</p> : null}
                            {versions.isLoading && selected ? <ListSkeleton rows={2} /> : null}
                            {selected && versions.data && !versions.data.documents.length ? <EmptyState title="No versions">This should not happen for a saved policy.</EmptyState> : null}
                            <ul className="grid max-h-80 gap-2 overflow-auto pr-1">
                                {(versions.data?.documents ?? []).map((version) => (
                                    <li key={version.id} className="grid gap-1 rounded-md border p-2 text-xs">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-medium">v{version.version}</span>
                                            <span className="text-muted-foreground">{relativeTime(version.createdAt)}</span>
                                        </div>
                                        <span className="truncate text-muted-foreground">{version.createdBy ?? 'unknown author'}</span>
                                        <div className="flex flex-wrap gap-1">
                                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setCompareVersion(version)} disabled={Boolean(compareVersion && compareVersion.id === version.id)}>
                                                Diff with editor
                                            </Button>
                                            <ConfirmDialog
                                                title={`Restore v${version.version}?`}
                                                description="This appends the old content as a new version. Nothing is deleted, so the current version stays in history."
                                                confirmLabel="Restore as new version"
                                                onConfirm={() => {
                                                    if (!canWrite) return;
                                                    save.mutate({ kind: POLICY_KIND, scope: POLICY_SCOPE, key: version.key, data: policyData(policySourceFrom(version)) });
                                                }}
                                            >
                                                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-warning hover:text-warning" disabled={!canWrite}>
                                                    <RotateCcwIcon /> Restore
                                                </Button>
                                            </ConfirmDialog>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                </div>

                {compareVersion ? (
                    <div className="grid gap-2 border-t pt-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-medium">v{compareVersion.version} → editor</h3>
                            <Button variant="outline" size="sm" onClick={() => setCompareVersion(null)}>Stop comparing</Button>
                        </div>
                        <DiffView lines={diffLines(policySourceFrom(compareVersion), text)} />
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}
