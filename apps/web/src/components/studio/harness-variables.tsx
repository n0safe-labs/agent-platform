/** Infers harness variables from a JSON sample or prompt placeholders, then hands them to the editor. */
import { useState } from 'react';
import { SparklesIcon } from 'lucide-react';
import type { HarnessVariable } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice } from '@/components/app/kit';
import { harnessApi } from './harness-tools';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

/** `name = default` lines the editor's variable field understands; no default means the bare name. */
export function variableLinesFromInference(variables: readonly HarnessVariable[]): string[] {
    return variables.map((variable) => {
        const fallback = variable.default;
        const text = fallback === null || fallback === undefined ? '' : String(fallback);
        return text ? `${variable.name} = ${text}` : variable.name;
    });
}

export function HarnessVariableInferenceDialog({
    open,
    defaultPrompt,
    existing,
    onClose,
    onInferred,
}: {
    open: boolean;
    defaultPrompt?: string;
    existing?: readonly string[];
    onClose: () => void;
    onInferred: (variables: HarnessVariable[]) => void;
}) {
    const [sample, setSample] = useState('{\n  \n}');
    const [prompt, setPrompt] = useState(defaultPrompt ?? '');
    const [variables, setVariables] = useState<HarnessVariable[] | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const infer = async () => {
        setBusy(true);
        setError('');
        try {
            const result = await harnessApi.inferVariables({
                ...(sample.trim() ? { sample } : {}),
                ...(prompt.trim() ? { prompt } : {}),
            });
            setVariables(result.variables as HarnessVariable[]);
            setWarnings(result.warnings);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const insert = () => {
        if (!variables) return;
        const fresh = existing ? variables.filter((variable) => !existing.includes(variable.name)) : variables;
        onInferred(fresh);
        onClose();
    };

    if (!open) return null;

    return (
        <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Infer variables</DialogTitle>
                    <DialogDescription>A JSON sample yields typed defaults; prompt placeholders yield the variables the prompt needs.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-3">
                    <Field label="JSON sample" hint="One example of the object a run receives. Nested keys become underscore names.">
                        <Textarea value={sample} rows={6} className="font-mono text-xs" spellCheck={false} onChange={(event) => setSample(event.target.value)} />
                    </Field>
                    <Field label="Prompt" hint="Every {{placeholder}} becomes a required string variable.">
                        <Textarea value={prompt} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setPrompt(event.target.value)} />
                    </Field>
                    <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void infer()}>
                        <SparklesIcon /> {busy ? 'Inferring…' : 'Infer variables'}
                    </Button>
                    {error ? <Notice tone="err" title="Could not infer variables">{error}</Notice> : null}
                    {warnings.length ? <Notice tone="warn" title="Notes">{warnings.join(' · ')}</Notice> : null}
                    {variables ? (
                        variables.length ? (
                            <div className="overflow-x-auto rounded-md border">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-muted/50 text-muted-foreground">
                                        <tr>
                                            <th className="px-2 py-1.5 font-medium">Name</th>
                                            <th className="px-2 py-1.5 font-medium">Type</th>
                                            <th className="px-2 py-1.5 font-medium">Required</th>
                                            <th className="px-2 py-1.5 font-medium">Default</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {variables.map((variable) => (
                                            <tr key={variable.name} className="border-t">
                                                <td className="px-2 py-1.5 font-mono">{variable.name}</td>
                                                <td className="px-2 py-1.5"><Badge variant="secondary">{variable.type}</Badge>{variable.options.length ? <span className="pl-1 text-muted-foreground">{variable.options.join(', ')}</span> : null}</td>
                                                <td className="px-2 py-1.5">{variable.required ? 'yes' : 'no'}</td>
                                                <td className="max-w-[24ch] truncate px-2 py-1.5 font-mono">{variable.default === null ? '—' : String(variable.default)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <Notice tone="info" title="Nothing inferred">Add a JSON object or a prompt with placeholders.</Notice>
                        )
                    ) : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!variables || variables.length === 0} onClick={insert}>Use these variables</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
