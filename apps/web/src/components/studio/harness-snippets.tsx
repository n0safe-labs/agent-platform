/** Reusable phase snippets: save a phase, insert a versioned snippet into any harness. */
import { useState } from 'react';
import { PackageOpenIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import type { HarnessSpec } from '@agent-platform/api-contracts';
import { Field, Notice, SelectField, TextField, toast } from '@/components/app/kit';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

interface SnippetEntry {
    key: string;
    version: number;
    snippet: {
        name: string;
        phase: { id: string; name: string; role: string };
        variables: Array<{ name: string }>;
        source: { scope: string; key: string; phaseId: string; version: number | null } | null;
        createdAt: string;
    };
}

interface InsertResult {
    phaseId: string;
    addedVariables: string[];
    warnings: string[];
    saved: boolean;
    document: { version: number };
}

/** Save the current phase as a snippet and insert stored snippets into this harness. */
export function HarnessSnippetsPanel({ scope, key, version, canWrite }: { scope: string; key: string; version: number; canWrite: boolean }) {
    const [snippets, setSnippets] = useState<SnippetEntry[]>([]);
    const [spec, setSpec] = useState<HarnessSpec | null>(null);
    const [phaseId, setPhaseId] = useState('');
    const [snippetKey, setSnippetKey] = useState('');
    const [insertKey, setInsertKey] = useState('');
    const [saveInsert, setSaveInsert] = useState(false);
    const [result, setResult] = useState<InsertResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const [list, composition] = await Promise.all([
                harnessApi.snippets({ scope }),
                harnessApi.composition({ document: { scope, key, version } }),
            ]);
            const entries = list.snippets as SnippetEntry[];
            const loaded = composition.spec as HarnessSpec;
            setSnippets(entries);
            setSpec(loaded);
            const first = loaded.phases[0]?.id ?? '';
            setPhaseId((current) => current || first);
            setInsertKey((current) => current || entries[0]?.key || '');
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const save = async () => {
        setError('');
        if (!snippetKey.trim()) {
            setError('Give the snippet a key.');
            return;
        }
        setBusy(true);
        try {
            await harnessApi.saveSnippet({ scope, key: snippetKey.trim(), document: { scope, key, version }, phaseId });
            toast.success(`Snippet “${snippetKey.trim()}” saved`);
            await load();
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const insert = async () => {
        setError('');
        if (!insertKey) {
            setError('Choose a snippet to insert.');
            return;
        }
        setBusy(true);
        try {
            const response = await harnessApi.insertSnippet({
                document: { scope, key, version },
                snippet: { scope, key: insertKey },
                save: saveInsert,
            });
            setResult(response as InsertResult);
            if (saveInsert) toast.success(`Phase ${response.phaseId} inserted as version ${response.document.version}`);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><PackageOpenIcon className="size-4" /> Phase snippets</p>
            <p className="text-xs text-muted-foreground">Snippets keep the phase, its prompt and the variables it uses. Inserting brings the missing variables and never overwrites a declared type.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>{busy ? 'Loading…' : 'Load snippets & phases'}</Button>
            {error ? <Notice tone="err" title="Snippet request failed">{error}</Notice> : null}
            {spec ? (
                <div className="grid gap-2 text-xs">
                    <div className="grid gap-2 sm:grid-cols-2">
                        <SelectField
                            label="Phase to save"
                            value={phaseId}
                            options={spec.phases.map((phase) => ({ value: phase.id, label: `${phase.name} (${phase.role})` }))}
                            onChange={(next) => setPhaseId(String(next))}
                        />
                        <Field label="Snippet key">
                            <TextField value={snippetKey} onChange={(value) => setSnippetKey(value)} placeholder="security-review" />
                        </Field>
                    </div>
                    <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy || !canWrite} onClick={() => void save()}>Save this phase as a snippet</Button>
                    <div className="grid gap-1">
                        <p className="font-medium uppercase tracking-wide text-muted-foreground">Library · {snippets.length}</p>
                        {snippets.length === 0 ? <p className="text-muted-foreground">No snippets in this scope yet.</p> : (
                            <ul className="grid gap-1">
                                {snippets.map((entry) => (
                                    <li key={entry.key} className="flex flex-wrap items-center gap-1 rounded-md border px-2 py-1">
                                        <span className="font-medium">{entry.key}</span>
                                        <Badge variant="outline">v{entry.version}</Badge>
                                        <span className="text-muted-foreground">{entry.snippet.phase.role} · {entry.snippet.phase.id}</span>
                                        {entry.snippet.variables.map((variable) => <Badge key={variable.name} variant="secondary">{`{{${variable.name}}}`}</Badge>)}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                        <SelectField
                            label="Insert snippet"
                            value={insertKey}
                            options={snippets.map((entry) => ({ value: entry.key, label: `${entry.key} · v${entry.version}` }))}
                            onChange={(next) => setInsertKey(String(next))}
                        />
                        <label className="flex items-end gap-2 pb-1">
                            <input type="checkbox" checked={saveInsert} onChange={(event) => setSaveInsert(event.target.checked)} />
                            Save as a new harness version
                        </label>
                    </div>
                    <Button type="button" size="sm" disabled={busy || (saveInsert && !canWrite)} onClick={() => void insert()}>
                        {saveInsert ? 'Insert & save new version' : 'Preview insert'}
                    </Button>
                </div>
            ) : null}
            {result ? (
                <div className="grid gap-1 text-xs">
                    <p>Inserted phase <code>{result.phaseId}</code>{result.saved ? ` in version ${result.document.version}` : ' (preview only)'}.</p>
                    <p>Variables added: {result.addedVariables.join(', ') || 'none'}.</p>
                    {result.warnings.map((warning) => <p key={warning} className="text-warning">{warning}</p>)}
                </div>
            ) : null}
        </section>
    );
}
