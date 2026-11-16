/** Visual output-contract builder and prompt diff over rendered harness prompts. */
import { useState } from 'react';
import { FileJsonIcon, GitCompareIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import type { HarnessContractField, HarnessContractFieldType } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, TextField } from '@/components/app/kit';
import { num, parseJsonObject, prettyJson, str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

type ContractBuild = Awaited<ReturnType<typeof harnessApi.outputContract>>;
type PromptDiff = Awaited<ReturnType<typeof harnessApi.promptDiff>>;

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');
const FIELD_TYPES: Array<{ value: HarnessContractFieldType; label: string }> = [
    { value: 'string', label: 'String' },
    { value: 'number', label: 'Number' },
    { value: 'integer', label: 'Integer' },
    { value: 'boolean', label: 'Boolean' },
    { value: 'array', label: 'Array' },
    { value: 'object', label: 'Object' },
];

const blankField = (): HarnessContractField => ({
    name: '',
    type: 'string',
    required: false,
    description: '',
    options: [],
    itemType: 'string',
});

/** Fields become a JSON Schema contract the executor validates the final answer against. */
export function HarnessOutputContractPanel() {
    const [fields, setFields] = useState<HarnessContractField[]>([{ ...blankField(), name: 'result', required: true }]);
    const [sample, setSample] = useState('');
    const [build, setBuild] = useState<ContractBuild | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const update = (index: number, patch: Partial<HarnessContractField>) =>
        setFields((current) => current.map((field, at) => (at === index ? { ...field, ...patch } : field)));

    const run = async () => {
        setBusy(true);
        setError('');
        try {
            setBuild(
                await harnessApi.outputContract({
                    fields,
                    format: 'json',
                    ...(sample.trim() ? { sample } : {}),
                }),
            );
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><FileJsonIcon className="size-4" /> Output contract</p>
            <p className="text-xs text-muted-foreground">Build the JSON fields the final answer must return. Required fields fail the run; the rest are documented in the generated schema.</p>
            <div className="grid gap-2">
                {fields.map((field, index) => (
                    <div key={index} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_auto_auto]">
                        <TextField label={index === 0 ? 'Field' : undefined} value={field.name} onChange={(value) => update(index, { name: value })} placeholder="patch" />
                        <SelectField
                            label={index === 0 ? 'Type' : undefined}
                            value={field.type}
                            options={FIELD_TYPES}
                            onChange={(value) => value && update(index, { type: value as HarnessContractFieldType })}
                        />
                        <div className="flex items-end gap-2">
                            <Button type="button" size="sm" variant="ghost" aria-label="Remove field" onClick={() => setFields((current) => current.filter((_, at) => at !== index))}>
                                <Trash2Icon />
                            </Button>
                        </div>
                        <div className="grid gap-2 sm:col-span-3 sm:grid-cols-2">
                            <TextField label="Description" value={field.description} onChange={(value) => update(index, { description: value })} />
                            <TextField
                                label="Enum options"
                                value={field.options.join(', ')}
                                onChange={(value) => update(index, { options: value.split(',').map((entry) => entry.trim()).filter(Boolean) })}
                                hint="Comma separated; turns the field into a string enum."
                            />
                        </div>
                        <div className="flex items-center gap-3 sm:col-span-3">
                            <label className="flex items-center gap-1.5 text-xs">
                                <input type="checkbox" checked={field.required} onChange={(event) => update(index, { required: event.target.checked })} />
                                Required
                            </label>
                            {field.type === 'array' ? (
                                <SelectField
                                    value={field.itemType}
                                    options={FIELD_TYPES.filter((entry) => entry.value !== 'array' && entry.value !== 'object').map((entry) => ({
                                        value: entry.value as 'string' | 'number' | 'integer' | 'boolean',
                                        label: entry.label,
                                    }))}
                                    onChange={(value) => value && update(index, { itemType: value as HarnessContractField['itemType'] })}
                                />
                            ) : null}
                        </div>
                    </div>
                ))}
            </div>
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="ghost" className="w-fit" onClick={() => setFields((current) => [...current, blankField()])}><PlusIcon /> Add field</Button>
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>{busy ? 'Building…' : 'Build contract'}</Button>
            </div>
            {error ? <Notice tone="err" title="Could not build the contract">{error}</Notice> : null}
            <Field label="Paste a payload to validate" hint="Optional; checked against the generated required fields and JSON validity.">
                <Textarea value={sample} rows={4} className="font-mono text-xs" spellCheck={false} placeholder='{ "result": "done" }' onChange={(event) => setSample(event.target.value)} />
            </Field>
            {build ? (
                <div className="grid gap-2 text-xs">
                    {build.problems.length ? (
                        <Notice tone="err" title="The field list is not ready">{build.problems.join('; ')}</Notice>
                    ) : (
                        <Notice tone="ok" title="Contract ready">{build.contract.fields.length ? `Required: ${build.contract.fields.join(', ')}.` : 'No field is required; the schema still documents every field.'}</Notice>
                    )}
                    {build.validation ? (
                        <Notice tone={build.validation.ok ? 'ok' : 'err'} title={build.validation.ok ? 'The sample matches' : 'The sample does not match'}>
                            {build.validation.ok ? 'Every required field is present.' : build.validation.problems.join('; ')}
                        </Notice>
                    ) : null}
                    {build.sampleJson ? (
                        <div className="grid gap-1">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">Sample payload</p>
                            <pre className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 whitespace-pre-wrap">{build.sampleJson}</pre>
                        </div>
                    ) : null}
                    {build.schemaJson ? (
                        <div className="grid gap-1">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">Generated JSON Schema</p>
                            <pre className="max-h-56 overflow-auto rounded-md border bg-muted/40 p-2 whitespace-pre-wrap">{build.schemaJson}</pre>
                        </div>
                    ) : null}
                    <div className="grid gap-1">
                        <p className="font-medium uppercase tracking-wide text-muted-foreground">Contract</p>
                        <pre className="max-h-40 overflow-auto rounded-md border bg-muted/40 p-2 whitespace-pre-wrap">{prettyJson(build.contract)}</pre>
                    </div>
                </div>
            ) : null}
        </section>
    );
}

function DiffLineRow({ line }: { line: PromptDiff['lines'][number] }) {
    const tone = line.kind === 'add' ? 'bg-emerald-500/10 text-emerald-700' : line.kind === 'remove' ? 'bg-destructive/10 text-destructive' : '';
    return (
        <div className={`grid grid-cols-[3rem_3rem_1fr] gap-2 px-2 py-0.5 font-mono text-[11px] ${tone}`}>
            <span className="text-muted-foreground">{line.beforeLine ?? ''}</span>
            <span className="text-muted-foreground">{line.afterLine ?? ''}</span>
            <span className="whitespace-pre-wrap">{line.kind === 'equal' ? line.text : `${line.kind === 'add' ? '+' : '-'} ${line.text}`}</span>
        </div>
    );
}

/** Render two stored phase prompts with chosen variable values, then diff them. */
export function HarnessPromptDiffPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [variables, setVariables] = useState('{\n  \n}');
    const [fromScope, setFromScope] = useState(scope);
    const [fromKey, setFromKey] = useState(key);
    const [fromVersion, setFromVersion] = useState(String(version));
    const [fromPhase, setFromPhase] = useState('');
    const [toScope, setToScope] = useState(scope);
    const [toKey, setToKey] = useState(key);
    const [toVersion, setToVersion] = useState(String(version));
    const [toPhase, setToPhase] = useState('');
    const [diff, setDiff] = useState<PromptDiff | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const side = (sideScope: string, sideKey: string, sideVersion: string, phaseId: string) => ({
        document: {
            scope: sideScope.trim() || scope,
            key: sideKey.trim() || key,
            ...(sideVersion.trim() ? { version: num(sideVersion, version) } : {}),
        },
        ...(phaseId.trim() ? { phaseId: phaseId.trim() } : {}),
    });

    const run = async () => {
        setError('');
        const values = variables.trim() ? parseJsonObject(variables) : { ok: true as const, value: {} };
        if (!values.ok) {
            setError(values.error);
            return;
        }
        setBusy(true);
        try {
            setDiff(
                await harnessApi.promptDiff({
                    from: side(fromScope, fromKey, fromVersion, fromPhase),
                    to: side(toScope, toKey, toVersion, toPhase),
                    variables: values.value,
                }),
            );
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const column = (
        label: string,
        values: { scope: string; key: string; version: string; phase: string },
        set: { scope: (value: string) => void; key: (value: string) => void; version: (value: string) => void; phase: (value: string) => void },
    ) => (
        <div className="grid gap-2 rounded-md border p-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
            <TextField label="Scope" value={values.scope} onChange={set.scope} />
            <TextField label="Harness key" value={values.key} onChange={set.key} />
            <TextField label="Version" type="number" value={values.version} onChange={set.version} hint="Blank reads the current version." />
            <TextField label="Phase id" value={values.phase} onChange={set.phase} hint="Blank uses the first phase." />
        </div>
    );

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><GitCompareIcon className="size-4" /> Prompt diff</p>
            <p className="text-xs text-muted-foreground">Renders both phase prompts with the same variable values, then diffs lines and words. Unresolved placeholders stay visible.</p>
            <div className="grid gap-3 sm:grid-cols-2">
                {column('From', { scope: fromScope, key: fromKey, version: fromVersion, phase: fromPhase }, { scope: setFromScope, key: setFromKey, version: setFromVersion, phase: setFromPhase })}
                {column('To', { scope: toScope, key: toKey, version: toVersion, phase: toPhase }, { scope: setToScope, key: setToKey, version: setToVersion, phase: setToPhase })}
            </div>
            <Field label="Variable values" hint="A JSON object shared by both sides.">
                <Textarea value={variables} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
            </Field>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>{busy ? 'Diffing…' : 'Render & diff'}</Button>
            {error ? <Notice tone="err" title="Could not diff the prompts">{error}</Notice> : null}
            {diff ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                        <Badge variant={diff.identical ? 'secondary' : 'default'}>{diff.identical ? 'identical' : 'changed'}</Badge>
                        <Badge variant="outline">{diff.stats.linesAdded} lines added</Badge>
                        <Badge variant="outline">{diff.stats.linesRemoved} removed</Badge>
                        <Badge variant="outline">{diff.stats.wordsAdded} words added</Badge>
                        <Badge variant="outline">{diff.stats.wordsRemoved} removed</Badge>
                        {diff.before.phaseId ? <Badge variant="secondary">{str(diff.before.phaseId)} → {str(diff.after.phaseId)}</Badge> : null}
                    </div>
                    <ul className="grid gap-0.5 text-muted-foreground">
                        {diff.summary.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                    <div className="max-h-72 overflow-auto rounded-md border">
                        {diff.lines.map((line, index) => <DiffLineRow key={index} line={line} />)}
                    </div>
                </div>
            ) : null}
        </section>
    );
}
