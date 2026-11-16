/** Server-backed harness previews and document transfer. The API compiles the stored version; nothing here starts a job. */
import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { createORPCClient } from '@orpc/client';
import type { ContractRouterClient } from '@orpc/contract';
import { OpenAPILink } from '@orpc/openapi-client/fetch';
import { useQueryClient } from '@tanstack/react-query';
import { CopyIcon, DownloadIcon, GitCompareIcon, ShieldCheckIcon, SparklesIcon, UploadIcon } from 'lucide-react';
import { harnessContract, type HarnessContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, TextField, toast } from '@/components/app/kit';
import { apiBaseUrl, invalidateRouters } from '@/lib/api';
import { linesOf, parseJsonObject, prettyJson, str } from '@/lib/studio';
import type { DocumentView } from './documents';
import { IssueList, ResultBlock } from './panels';
import { parseHarness } from './specs';

const link = new OpenAPILink(harnessContract, {
    url: apiBaseUrl,
    fetch: (request, init) => globalThis.fetch(request, { ...init, credentials: 'include' }),
});

export const harnessApi = createORPCClient<ContractRouterClient<HarnessContract>>(link);

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

function analysisRuntime(knownTools: string, features: string, providers: string) {
    const toolNames = linesOf(knownTools);
    const featureNames = linesOf(features);
    const providerNames = linesOf(providers);
    const runtime =
        featureNames.length || providerNames.length || toolNames.length
            ? { name: 'studio', version: '1.0.0', features: featureNames, tools: toolNames, providers: providerNames }
            : undefined;
    return { knownTools: toolNames.length ? toolNames : undefined, runtime };
}

/** Lint the stored version, including tools the runtime knows and the features it declares. */
export function HarnessValidationPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [knownTools, setKnownTools] = useState('');
    const [features, setFeatures] = useState('');
    const [providers, setProviders] = useState('');
    const [result, setResult] = useState<unknown>(undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setBusy(true);
        setError('');
        try {
            const { knownTools: tools, runtime } = analysisRuntime(knownTools, features, providers);
            setResult(
                await harnessApi.lint({
                    document: { scope, key, version },
                    ...(tools ? { knownTools: tools } : {}),
                    ...(runtime ? { runtime } : {}),
                }),
            );
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const report = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
    const capabilities = report?.capabilities && typeof report.capabilities === 'object' ? (report.capabilities as Record<string, unknown>) : null;
    const missing = Array.isArray(capabilities?.missing) ? capabilities.missing : [];

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><ShieldCheckIcon className="size-4" /> Validate the stored version</p>
            <p className="text-xs text-muted-foreground">Checks tools, variables, budgets and completion against this immutable version, plus the runtime features you declare.</p>
            <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Known tools" hint="One per line; blank skips unknown-tool checks.">
                    <Textarea value={knownTools} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setKnownTools(event.target.value)} />
                </Field>
                <Field label="Runtime features" hint="One per line.">
                    <Textarea value={features} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setFeatures(event.target.value)} />
                </Field>
                <Field label="Runtime providers" hint="One per line.">
                    <Textarea value={providers} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setProviders(event.target.value)} />
                </Field>
            </div>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>
                <ShieldCheckIcon /> {busy ? 'Validating…' : 'Validate'}
            </Button>
            {error ? <Notice tone="err" title="Could not lint this version">{error}</Notice> : null}
            {result !== undefined ? <IssueList result={result} /> : null}
            {missing.length ? (
                <ul className="grid gap-1 text-xs">
                    {missing.map((gap) => {
                        const entry = gap && typeof gap === 'object' ? (gap as Record<string, unknown>) : {};
                        return <li key={str(entry.capability)} className="rounded-md border border-destructive/40 px-2 py-1 text-destructive">{str(entry.reason, str(entry.capability))}</li>;
                    })}
                </ul>
            ) : null}
        </section>
    );
}

interface ExecutionProfile {
    ok: boolean;
    systemPrompt: string;
    toolAllowlist: string[];
    budgets: unknown;
    completionChecks: unknown;
    capabilities?: unknown;
    refusal: { reasons: string[] } | null;
    warnings: string[];
    phases: Array<{ id: string; role: string; toolAllowlist: string[] }>;
}

function ProfilePreview({ profile }: { profile: ExecutionProfile }) {
    return (
        <div className="grid gap-3">
            {profile.refusal ? <Notice tone="err" title="The harness would refuse to run">{profile.refusal.reasons.join('; ')}</Notice> : <Notice tone="ok" title="Ready to run">The stored harness compiles with these variables.</Notice>}
            {profile.systemPrompt ? (
                <div className="grid gap-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Rendered system prompt</p>
                    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{profile.systemPrompt}</pre>
                </div>
            ) : null}
            <div className="grid gap-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Tool allowlist</p>
                <div className="flex flex-wrap gap-1">
                    {profile.toolAllowlist.length ? profile.toolAllowlist.map((tool) => <Badge key={tool} variant="secondary">{tool}</Badge>) : <span className="text-xs text-muted-foreground">No restriction: the runtime&apos;s own tools apply.</span>}
                </div>
            </div>
            <ResultBlock label="Budgets" value={profile.budgets} />
            {profile.capabilities !== undefined ? <ResultBlock label="Resolved capabilities" value={profile.capabilities} /> : null}
            <ResultBlock label="Completion checks" value={profile.completionChecks} />
            {profile.phases.length ? (
                <ul className="grid gap-1 text-xs">
                    {profile.phases.map((phase) => (
                        <li key={phase.id} className="rounded-md border px-3 py-2">
                            <span className="font-medium">{phase.id}</span> · {phase.role} · {phase.toolAllowlist.join(', ') || 'no tools'}
                        </li>
                    ))}
                </ul>
            ) : null}
            {profile.warnings.length ? <ResultBlock label="Warnings" value={profile.warnings} /> : null}
        </div>
    );
}

/** Compile the stored harness with sample variables and a declared runtime, without creating a job. */
export function HarnessSimulatePanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [variables, setVariables] = useState('{\n  \n}');
    const [features, setFeatures] = useState('');
    const [tools, setTools] = useState('');
    const [result, setResult] = useState<{ profile: ExecutionProfile; lint: unknown } | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        const parsed = parseJsonObject(variables);
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        setBusy(true);
        setError('');
        try {
            const runtime = analysisRuntime(tools, features, '').runtime;
            const response = await harnessApi.simulate({
                document: { scope, key, version },
                variables: parsed.value,
                ...(runtime ? { runtime } : {}),
            });
            setResult({ profile: response.profile as ExecutionProfile, lint: response.lint });
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="text-sm font-medium">Simulate compilation</p>
            <p className="text-xs text-muted-foreground">Compiles this stored version with sample variables: system prompt, tool allowlist, budgets, checks and refusal reasons. No job is created.</p>
            <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Variables" hint="A JSON object.">
                    <Textarea value={variables} rows={4} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
                </Field>
                <Field label="Runtime features" hint="One per line.">
                    <Textarea value={features} rows={4} className="font-mono text-xs" spellCheck={false} onChange={(event) => setFeatures(event.target.value)} />
                </Field>
                <Field label="Runtime tools" hint="One per line.">
                    <Textarea value={tools} rows={4} className="font-mono text-xs" spellCheck={false} onChange={(event) => setTools(event.target.value)} />
                </Field>
            </div>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>
                <GitCompareIcon /> {busy ? 'Compiling…' : 'Compile stored version'}
            </Button>
            {error ? <Notice tone="err" title="Could not compile this version">{error}</Notice> : null}
            {result ? <ProfilePreview profile={result.profile} /> : null}
            {result ? <IssueList result={result.lint} /> : null}
        </section>
    );
}

interface DiffReport {
    summary: string[];
    diff: unknown;
}

/** Compare two stored versions through the API and show the plain-language summary. */
export function HarnessDiffPanel({ scope, key, versions }: { scope: string; key: string; versions: ReadonlyArray<{ version: number }> }) {
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [result, setResult] = useState<DiffReport | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const options = versions.map((entry) => ({ value: String(entry.version), label: `v${entry.version}` }));

    const run = async () => {
        setBusy(true);
        setError('');
        try {
            const report = await harnessApi.diff({
                from: { scope, key, version: Number(from) },
                to: { scope, key, version: Number(to) },
            });
            setResult(report as DiffReport);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="text-sm font-medium">Compare stored versions</p>
            <div className="grid gap-3 sm:grid-cols-2">
                <SelectField label="From" value={from} options={options} onChange={setFrom} placeholder="Version…" />
                <SelectField label="To" value={to} options={options} onChange={setTo} placeholder="Version…" />
            </div>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy || !from || !to || from === to} onClick={() => void run()}>
                <GitCompareIcon /> {busy ? 'Comparing…' : 'Compare'}
            </Button>
            {error ? <Notice tone="err" title="Could not compare these versions">{error}</Notice> : null}
            {result ? (
                <div className="grid gap-2">
                    <ul className="grid gap-1 text-sm">
                        {result.summary.map((line) => <li key={line} className="rounded-md border px-3 py-2">{line}</li>)}
                    </ul>
                    <ResultBlock label="Structured diff" value={result.diff} />
                </div>
            ) : null}
        </section>
    );
}

/** Copy a document to another key or scope; the API refuses a collision. */export function HarnessCloneButton({ document, onCloned }: { document: DocumentView; onCloned?: (document: DocumentView) => void }) {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [key, setKey] = useState(`${document.key}-copy`);
    const [scope, setScope] = useState(document.scope);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const clone = async () => {
        setBusy(true);
        setError('');
        try {
            const result = await harnessApi.clone({
                from: { scope: document.scope, key: document.key, version: document.version },
                to: { scope, key },
                ...(name.trim() ? { name: name.trim() } : {}),
            });
            toast.success(`Cloned to ${scope}/${key}`);
            void invalidateRouters(queryClient, 'documents');
            onCloned?.(result.document);
            setOpen(false);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Button size="sm" variant="ghost" onClick={() => setOpen(true)}><CopyIcon /> Clone</Button>
            {open ? (
                <Dialog open onOpenChange={(next) => { if (!next) setOpen(false); }}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>Clone {document.key}</DialogTitle>
                            <DialogDescription>Copies version {document.version} to a new key. An existing key is refused, never overwritten.</DialogDescription>
                        </DialogHeader>
                        <div className="grid gap-3">
                            <TextField label="Scope" value={scope} onChange={setScope} hint="global, an organisation, a project…" />
                            <TextField label="New key" value={key} onChange={setKey} />
                            <TextField label="Name" value={name} onChange={setName} placeholder={`${document.key} copy`} />
                            {error ? <Notice tone="err">{error}</Notice> : null}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                            <Button type="button" disabled={busy || !key.trim() || !scope.trim()} onClick={() => void clone()}>{busy ? 'Cloning…' : 'Clone'}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </>
    );
}

/** Export one stored harness as JSON, or import a validated JSON file into a key. */
export function HarnessTransfer({ scope, documents, canWrite }: { scope: string; documents: readonly DocumentView[]; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState('');
    const [text, setText] = useState('');
    const [key, setKey] = useState('');
    const [overwrite, setOverwrite] = useState(false);
    const [issues, setIssues] = useState<unknown>(undefined);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const options = documents.map((document) => ({ value: document.key, label: document.key }));
    const selectedDocument = documents.find((document) => document.key === selected);

    const download = async () => {
        if (!selectedDocument) return;
        setBusy(true);
        setError('');
        try {
            const { document } = await harnessApi.export({ scope, key: selectedDocument.key });
            const blob = new Blob([prettyJson(document.data)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = globalThis.document.createElement('a');
            anchor.href = url;
            anchor.download = `${document.key}.json`;
            anchor.click();
            URL.revokeObjectURL(url);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const loadFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setText(await file.text());
        setIssues(undefined);
        setError('');
    };

    const importJson = async () => {
        setError('');
        setIssues(undefined);
        const parsed = parseJsonObject(text);
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        const harness = parseHarness(parsed.value);
        if (!harness.ok) {
            setIssues(harness.issues);
            return;
        }
        setBusy(true);
        try {
            const result = await harnessApi.import({ scope, key: key.trim(), data: parsed.value, overwrite });
            toast.success(`${result.created ? 'Imported' : 'Replaced'} ${key}`);
            setText('');
            setKey('');
            void invalidateRouters(queryClient, 'documents');
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><DownloadIcon className="size-4" /> Export / import JSON</p>
            <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                    <SelectField label="Stored harness" value={selected} options={options} onChange={setSelected} placeholder="Pick one…" />
                    <Button type="button" size="sm" variant="outline" className="w-fit" disabled={!selectedDocument || busy} onClick={() => void download()}><DownloadIcon /> Export</Button>
                </div>
                <div className="grid gap-2">
                    <TextField label="Import into key" value={key} onChange={setKey} placeholder={selected || 'my-harness'} />
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <input type="file" accept="application/json,.json" className="text-xs" onChange={(event) => void loadFile(event)} />
                        <label className="flex items-center gap-1.5">
                            <input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
                            Overwrite an existing key
                        </label>
                    </div>
                </div>
            </div>
            <Field label="Harness JSON" hint="Paste a harness or pick a file. It is validated before the API stores it.">
                <Textarea value={text} rows={5} className="font-mono text-xs" spellCheck={false} onChange={(event) => { setText(event.target.value); setIssues(undefined); }} />
            </Field>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={!canWrite || busy || !text.trim() || !key.trim()} onClick={() => void importJson()}>
                <UploadIcon /> {busy ? 'Saving…' : 'Validate & import'}
            </Button>
            {error ? <Notice tone="err" title="Could not import this JSON">{error}</Notice> : null}
            {issues !== undefined ? <IssueList result={issues} /> : null}
            {!canWrite ? <p className="text-xs text-muted-foreground">Importing needs write access.</p> : null}
        </section>
    );
}

/** Run the stored harness against recorded samples, offline: score, failures and regressions. */
export function HarnessConformancePanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [samples, setSamples] = useState('[\n  { "name": "sample", "variables": {}, "expected": { "compileOk": true, "lintOk": true } }\n]');
    const [result, setResult] = useState<unknown>(undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setBusy(true);
        setError('');
        const parsed = parseJsonObject(samples);
        if (!parsed.ok || !Array.isArray(parsed.value)) {
            setError(parsed.ok ? 'Samples must be a JSON array.' : parsed.error);
            setBusy(false);
            return;
        }
        try {
            setResult(await harnessApi.conformance({ document: { scope, key, version }, samples: parsed.value as unknown as never[] }));
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const report = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
    const regressions = Array.isArray(report?.regressions) ? report.regressions : [];

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><GitCompareIcon className="size-4" /> Conformance samples</p>
            <p className="text-xs text-muted-foreground">Recorded task samples replay offline against this version. A sample that used to pass and now fails is a regression.</p>
            <Field label="Samples JSON" hint="Array of { name, variables, expected: { compileOk, lintOk, lintCodes, phaseIds, output }, previousStatus }.">
                <Textarea value={samples} rows={6} className="font-mono text-xs" spellCheck={false} onChange={(event) => setSamples(event.target.value)} />
            </Field>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>
                <GitCompareIcon /> {busy ? 'Running…' : 'Run conformance'}
            </Button>
            {error ? <Notice tone="err" title="Conformance could not run">{error}</Notice> : null}
            {report ? (
                <div className="grid gap-2 text-xs">
                    <p>{str(report.passed, '0')} / {str(report.total, '0')} passed · score {str(report.score, '0')}</p>
                    {regressions.length ? (
                        <ul className="grid gap-1">
                            {regressions.map((name) => <li key={str(name)} className="rounded-md border border-destructive/40 px-2 py-1 text-destructive">Regression: {str(name)}</li>)}
                        </ul>
                    ) : <p className="text-muted-foreground">No regression.</p>}
                    <ResultBlock label="Sample results" value={report.results} />
                </div>
            ) : null}
        </section>
    );
}

/** Parse AGENTS.md / CLAUDE.md / .cursor rules into a draft harness. Preview only: nothing is saved. */
export function HarnessImportConfigPanel({ scope }: { scope: string }) {
    const [files, setFiles] = useState<Array<{ path: string; content: string }>>([]);
    const [result, setResult] = useState<unknown>(undefined);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async (event: ChangeEvent<HTMLInputElement>) => {
        const picked = [...(event.target.files ?? [])];
        if (picked.length === 0) return;
        const loaded = await Promise.all(
            picked.map(async (file) => ({ path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, content: await file.text() })),
        );
        setFiles(loaded);
    };

    const run = async () => {
        if (files.length === 0) return;
        setBusy(true);
        setError('');
        try {
            setResult(await harnessApi.importConfig({ files }));
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><UploadIcon className="size-4" /> Import agent config</p>
            <p className="text-xs text-muted-foreground">Pick AGENTS.md, CLAUDE.md or .cursor/rules files for {scope}. The API returns a draft harness and its preview; nothing is saved.</p>
            <input type="file" multiple accept=".md,.mdc,text/markdown" className="text-xs" onChange={(event) => void load(event)} />
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy || files.length === 0} onClick={() => void run()}>
                    <UploadIcon /> {busy ? 'Parsing…' : `Parse ${files.length || ''} file${files.length === 1 ? '' : 's'}`}
                </Button>
                {files.length ? <span className="text-xs text-muted-foreground">{files.map((file) => file.path).join(', ')}</span> : null}
            </div>
            {error ? <Notice tone="err" title="Could not import these files">{error}</Notice> : null}
            {result !== undefined ? <ResultBlock label="Draft (not saved)" value={result} /> : null}
        </section>
    );
}

interface LintFixPatch {
    path: string;
    before: unknown;
    after: unknown;
}

interface LintFix {
    id: string;
    code: string;
    phaseId: string | null;
    title: string;
    description: string;
    patches: LintFixPatch[];
}

interface LintFixPreview {
    applied: string[];
    skipped: string[];
    saved: boolean;
    remaining: unknown;
}

const patchText = (value: unknown): string => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > 90 ? `${text.slice(0, 89)}…` : text;
};

/** Lint the stored version, show a concrete patch per fixable issue, preview and apply as a new version. */
export function HarnessLintFixPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const queryClient = useQueryClient();
    const [knownTools, setKnownTools] = useState('');
    const [fixes, setFixes] = useState<LintFix[] | null>(null);
    const [manual, setManual] = useState<Array<{ code: string; severity: string; message: string }>>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [preview, setPreview] = useState<LintFixPreview | null>(null);
    const [busy, setBusy] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    const document = { scope, key, version };

    const find = async () => {
        setBusy(true);
        setError('');
        try {
            const tools = linesOf(knownTools);
            const result = await harnessApi.lintFixes({ document, ...(tools.length ? { knownTools: tools } : {}) });
            const list = result.fixes as LintFix[];
            setFixes(list);
            setSelected(list.map((fix) => fix.id));
            setManual(result.manual as Array<{ code: string; severity: string; message: string }>);
            setPreview(null);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const apply = async (save: boolean) => {
        if (save) setSaving(true);
        else setBusy(true);
        setError('');
        try {
            const result = await harnessApi.applyLintFixes({
                document,
                fixIds: selected,
                save,
                ...(linesOf(knownTools).length ? { knownTools: linesOf(knownTools) } : {}),
            });
            setPreview(result as LintFixPreview);
            if (save) {
                toast.success(`Fixes applied as version ${result.document.version}`);
                void invalidateRouters(queryClient, 'documents');
                setFixes([]);
                setManual([]);
            }
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
            setSaving(false);
        }
    };

    const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><SparklesIcon className="size-4" /> Automatic lint fixes</p>
            <p className="text-xs text-muted-foreground">One patch per fixable issue: add a missing completion contract, drop unknown tools, resolve budget conflicts and dangling references. Preview first; saving writes a new version.</p>
            <Field label="Known tools" hint="One per line; needed to spot unknown tool grants.">
                <Textarea value={knownTools} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setKnownTools(event.target.value)} />
            </Field>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void find()}>
                <SparklesIcon /> {busy ? 'Finding fixes…' : 'Find fixes'}
            </Button>
            {error ? <Notice tone="err" title="Could not apply these fixes">{error}</Notice> : null}

            {fixes ? (
                fixes.length === 0 ? (
                    <Notice tone="ok" title="Nothing to fix">No automatic fix is available for this version.</Notice>
                ) : (
                    <div className="grid gap-2">
                        <ul className="grid gap-1.5">
                            {fixes.map((fix) => (
                                <li key={fix.id} className="grid gap-1 rounded-md border px-3 py-2 text-xs">
                                    <label className="flex items-start gap-2">
                                        <input
                                            type="checkbox"
                                            className="mt-0.5"
                                            checked={selected.includes(fix.id)}
                                            onChange={() => toggle(fix.id)}
                                        />
                                        <span>
                                            <span className="font-medium">{fix.title}</span>
                                            <span className="block text-muted-foreground">{fix.description}</span>
                                        </span>
                                    </label>
                                    {fix.patches.map((patch) => (
                                        <span key={patch.path} className="grid gap-0.5 pl-6 font-mono text-[11px] text-muted-foreground">
                                            <span>{patch.path}</span>
                                            <span className="text-destructive">{patchText(patch.before)}</span>
                                            <span className="text-success">{patchText(patch.after)}</span>
                                        </span>
                                    ))}
                                </li>
                            ))}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" variant="outline" disabled={busy || selected.length === 0} onClick={() => void apply(false)}>
                                {busy ? 'Previewing…' : 'Preview'}
                            </Button>
                            <Button type="button" size="sm" disabled={saving || busy || selected.length === 0} onClick={() => void apply(true)}>
                                {saving ? 'Saving…' : 'Apply & save new version'}
                            </Button>
                        </div>
                    </div>
                )
            ) : null}

            {manual.length ? (
                <div className="grid gap-1 text-xs">
                    <p className="font-medium uppercase tracking-wide text-muted-foreground">Needs a person</p>
                    {manual.map((issue) => (
                        <p key={`${issue.code}-${issue.message}`} className="rounded-md border border-warning/40 px-2 py-1 text-warning">{issue.message}</p>
                    ))}
                </div>
            ) : null}

            {preview ? (
                <div className="grid gap-2 text-xs">
                    <p className="text-muted-foreground">
                        {preview.applied.length} applied{preview.skipped.length ? `, ${preview.skipped.length} skipped` : ''}{preview.saved ? ', saved as a new version' : ' (preview, nothing saved)'}.
                    </p>
                    <IssueList result={preview.remaining} empty="The patched spec has no remaining issues." />
                </div>
            ) : null}
        </section>
    );
}
