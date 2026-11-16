/** Inline phase prompt editing with variable suggestions, lint, preview and save; plus the deterministic spec explanation. */
import { useState } from 'react';
import { BookOpenIcon, PencilIcon, SparklesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import type { HarnessSpec } from '@agent-platform/api-contracts';
import { Field, Notice, SelectField, toast } from '@/components/app/kit';
import { parseJsonObject, str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

interface PromptIssue {
    code: string;
    severity: 'error' | 'warning';
    message: string;
}

interface Suggestion {
    name: string;
    token: string;
    type: string;
    declared: boolean;
}

interface EditResult {
    document: { version: number };
    issues: PromptIssue[];
    suggestions: Suggestion[];
    preview: { text: string; missing: string[]; characters: number };
    lint: { ok: boolean; errors: string[]; warnings: string[] };
    saved: boolean;
}

/** Edit one phase prompt in place. The API lints against the declared variables and renders the preview. */
export function HarnessPromptEditorPanel({ scope, key, version, canWrite }: { scope: string; key: string; version: number; canWrite: boolean }) {
    const [spec, setSpec] = useState<HarnessSpec | null>(null);
    const [phaseId, setPhaseId] = useState('');
    const [prompt, setPrompt] = useState('');
    const [variables, setVariables] = useState('{}');
    const [result, setResult] = useState<EditResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.composition({ document: { scope, key, version } });
            const loaded = response.spec as HarnessSpec;
            setSpec(loaded);
            const first = loaded.phases[0];
            if (first) {
                setPhaseId(first.id);
                setPrompt(first.prompt);
            }
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const pickPhase = (next: string) => {
        setPhaseId(next);
        setPrompt(spec?.phases.find((phase) => phase.id === next)?.prompt ?? '');
        setResult(null);
    };

    const run = async (save: boolean) => {
        setError('');
        const parsed = parseJsonObject(variables.trim() || '{}');
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        setBusy(true);
        try {
            const response = await harnessApi.editPrompt({
                document: { scope, key, version },
                phaseId,
                prompt,
                ...(Object.keys(parsed.value).length ? { variables: parsed.value } : {}),
                save,
            });
            setResult(response as unknown as EditResult);
            if (save) toast.success(`Prompt saved as version ${response.document.version}`);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const append = (token: string) => setPrompt((current) => `${current}${current.endsWith(' ') || current === '' ? '' : ' '}${token}`);

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><PencilIcon className="size-4" /> Phase prompt editor</p>
            <p className="text-xs text-muted-foreground">Edit one phase prompt with `{'{'}variable{'}'}` autocomplete, live lint against the declared variables and a rendered preview. Saving writes a new document version.</p>
            {!spec ? (
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                    {busy ? 'Loading…' : 'Load phases'}
                </Button>
            ) : (
                <div className="grid gap-2">
                    <div className="grid gap-2 sm:grid-cols-2">
                        <SelectField
                            label="Phase"
                            value={phaseId}
                            options={spec.phases.map((phase) => ({ value: phase.id, label: `${phase.name} (${phase.role})` }))}
                            onChange={(next) => pickPhase(String(next))}
                        />
                        <Field label="Preview variables" hint="JSON object; unresolved placeholders stay visible.">
                            <Textarea value={variables} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
                        </Field>
                    </div>
                    <Field label="Prompt" hint="Placeholders use double braces.">
                        <Textarea value={prompt} rows={12} className="font-mono text-xs" spellCheck={false} onChange={(event) => setPrompt(event.target.value)} />
                    </Field>
                    <div className="flex flex-wrap gap-1">
                        {(result?.suggestions ?? spec.variables.map((variable) => ({ name: variable.name, token: `{{${variable.name}}}`, type: variable.type, declared: true }))).map((suggestion) => (
                            <button key={suggestion.name} type="button" onClick={() => append(suggestion.token)} title={suggestion.type}>
                                <Badge variant={suggestion.declared ? 'secondary' : 'outline'}>{suggestion.token}</Badge>
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(false)}>
                            <SparklesIcon /> {busy ? 'Checking…' : 'Preview & lint'}
                        </Button>
                        <Button type="button" size="sm" disabled={busy || !canWrite} onClick={() => void run(true)}>Save new version</Button>
                    </div>
                </div>
            )}
            {error ? <Notice tone="err" title="Could not edit the prompt">{error}</Notice> : null}
            {result ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                        <Badge variant="secondary">{result.preview.characters} characters</Badge>
                        <Badge variant={result.issues.some((issue) => issue.severity === 'error') ? 'destructive' : 'secondary'}>{result.issues.length} issue(s)</Badge>
                        {result.saved ? <Badge variant="secondary">saved v{result.document.version}</Badge> : null}
                    </div>
                    {result.issues.length ? (
                        <ul className="grid gap-1">
                            {result.issues.map((issue) => (
                                <li key={`${issue.code}-${issue.message}`} className={issue.severity === 'error' ? 'text-destructive' : 'text-warning'}>
                                    {issue.severity === 'error' ? 'Error' : 'Warning'}: {issue.message}
                                </li>
                            ))}
                        </ul>
                    ) : <Notice tone="ok" title="Prompt is sound">No variable issues in this draft.</Notice>}
                    {result.preview.missing.length ? <p className="text-muted-foreground">Unresolved: {result.preview.missing.join(', ')}</p> : null}
                    <pre className="max-h-60 overflow-auto rounded-md border bg-muted/30 p-2 whitespace-pre-wrap">{result.preview.text}</pre>
                </div>
            ) : null}
        </section>
    );
}

interface Explanation {
    headline: string;
    paragraphs: string[];
    phases: string[];
    tools: string[];
    budgets: string[];
    checks: string[];
    capabilities: string[];
    risks: Array<{ kind: string; message: string; phaseId: string | null }>;
}

const explanationGroups = (explanation: Explanation) => [
    { label: 'Phases', lines: explanation.phases },
    { label: 'Tools', lines: explanation.tools },
    { label: 'Budgets', lines: explanation.budgets },
    { label: 'Checks', lines: explanation.checks },
    { label: 'Capabilities', lines: explanation.capabilities },
];

/** A deterministic plain-language summary of the stored spec, written by the API, not by a model. */
export function HarnessExplainPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [explanation, setExplanation] = useState<Explanation | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.explain({ document: { scope, key, version } });
            setExplanation(response.explanation as Explanation);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><BookOpenIcon className="size-4" /> Explain this spec</p>
            <p className="text-xs text-muted-foreground">Plain-language summary of the phases, tools, budgets, checks, capabilities and risky grants. Deterministic: no model call.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                {busy ? 'Reading…' : 'Explain the harness'}
            </Button>
            {error ? <Notice tone="err" title="Could not explain the harness">{error}</Notice> : null}
            {explanation ? (
                <div className="grid gap-2 text-xs">
                    <p className="text-sm font-medium">{explanation.headline}</p>
                    {explanation.paragraphs.map((line) => <p key={line} className="text-muted-foreground">{line}</p>)}
                    {explanationGroups(explanation).map((group) => (
                        <div key={group.label} className="grid gap-0.5">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">{group.label}</p>
                            <ul className="grid gap-0.5">{group.lines.map((line) => <li key={line}>{str(line)}</li>)}</ul>
                        </div>
                    ))}
                    <div className="grid gap-0.5">
                        <p className="font-medium uppercase tracking-wide text-muted-foreground">Risky grants</p>
                        {explanation.risks.length ? (
                            <ul className="grid gap-0.5 text-warning">
                                {explanation.risks.map((risk) => <li key={`${risk.kind}-${risk.message}`}>{risk.message}</li>)}
                            </ul>
                        ) : <p className="text-muted-foreground">No risky grant detected.</p>}
                    </div>
                </div>
            ) : null}
        </section>
    );
}
