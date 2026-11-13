import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { CheckboxGroup, Field, LoadingButton, SelectField, StatusBadge, SwitchField } from '@/components/app/kit';
import { NumberField } from '@/components/typed/number-field';
import { OptionPicker } from '@/components/typed/option-picker';
import { TagInput } from '@/components/typed/tag-input';
import { orpc } from '@/lib/api';
import { applicability, counterText, factBadges, limitEfforts, localIssue, placeholderFor, type ModelFacts, type PickerOption } from '@/lib/field-options';
import { cn } from '@/lib/utils';
import type { Plugin } from './plugin-card';

export type ConfigValue = string | number | boolean | string[];
/** What the form holds: unset numbers are null, unset lists are empty. */
export type FormValues = Record<string, ConfigValue | null | undefined>;
type PluginField = Plugin['fields'][number];
/** What the form needs of a plugin: its id (for element ids), its settings and which secrets are stored. A source form passes no secrets. */
export type FieldsOwner = Pick<Plugin, 'id' | 'fields' | 'secrets'>;

const labelOf = (field: PluginField) => `${field.label}${'required' in field && field.required ? ' *' : ''}`;

/** The value a field shows when nothing is stored: its default, or an empty one of the right type. */
export function emptyValue(field: PluginField): ConfigValue | null {
    switch (field.type) {
        case 'toggle':
            return field.default ?? false;
        case 'number':
            return field.default ?? null;
        case 'multiselect':
        case 'list':
            return field.default ?? [];
        case 'secret':
            return '';
        default:
            return 'default' in field && field.default !== undefined ? (field.default as ConfigValue) : '';
    }
}

/** Whether a required setting still has nothing in it. */
export function isEmpty(field: PluginField, value: ConfigValue | null | undefined): boolean {
    if (field.type === 'toggle') return false;
    if (value === null || value === undefined) return true;
    if (Array.isArray(value)) return value.length === 0;
    return typeof value === 'string' ? value.trim() === '' : false;
}

/** A pattern from a manifest as a regular expression, or null when it is not valid. */
const compile = (pattern?: string): RegExp | null => {
    if (!pattern) return null;
    try {
        return new RegExp(`^(?:${pattern})$`);
    } catch {
        return null;
    }
};


type DynamicSpec = { search?: boolean; allowCustom?: boolean };
/** The "values can be listed at run time" attribute of a setting, wherever its kind keeps it; null for an ordinary setting. */
export function dynamicSpec(field: PluginField): (Required<DynamicSpec>) | null {
    const raw = field.type === 'text' || field.type === 'list' ? field.options : field.type === 'select' || field.type === 'multiselect' ? field.dynamicOptions : undefined;
    if (!raw) return null;
    return { search: raw.search ?? false, allowCustom: raw.allowCustom ?? (field.type === 'text' || field.type === 'list') };
}

const staticOptions = (field: PluginField): PickerOption[] => (field.type === 'select' || field.type === 'multiselect' ? field.options.map((option) => ({ value: option.value, label: option.label, hint: option.hint })) : []);

/** What the model picker tells about the chosen model: badges for what it can do, and its description. */
export function FactsLine({ facts }: { facts: ModelFacts | null | undefined }) {
    const badges = factBadges(facts);
    if (!badges.length && !facts?.description) return null;
    return (
        <div className="grid gap-1" data-testid="model-facts">
            {badges.length ? (
                <div className="flex flex-wrap gap-1.5">
                    {badges.map((badge) => (
                        <Badge key={badge.key} variant={badge.tone === 'on' ? 'secondary' : 'outline'} className={cn('text-[11px] font-normal', badge.tone === 'off' && 'text-muted-foreground')}>{badge.label}</Badge>
                    ))}
                </div>
            ) : null}
            {facts?.description ? <p className="text-xs text-muted-foreground">{facts.description}</p> : null}
        </div>
    );
}

/**
 * A setting whose valid values the plugin can list: a searchable picker fed by `plugins.fieldOptions`, with a loading state,
 * the provider's error next to Retry and a way to type the value instead, and stored values that are not listed kept visible.
 */
function DynamicField({ pluginId, field, spec, value, set, error, reportFacts, onFacts }: {
    pluginId: string;
    field: PluginField;
    spec: Required<DynamicSpec>;
    value: ConfigValue | null | undefined;
    set: (key: string, value: ConfigValue | null) => void;
    error?: string;
    /** Tell the form what is known about the chosen option (a model's capabilities). */
    reportFacts: boolean;
    onFacts: (key: string, facts: ModelFacts | null) => void;
}) {
    const multiple = field.type === 'list' || field.type === 'multiselect';
    const chosen = multiple ? (Array.isArray(value) ? value : []) : typeof value === 'string' && value ? [value] : [];
    const [query, setQuery] = useState('');
    const [typing, setTyping] = useState(false);
    const result = useQuery({
        ...orpc.plugins.fieldOptions.queryOptions({ input: { pluginId, key: field.key, ...(spec.search && query ? { query } : {}) } }),
        staleTime: 20_000,
        retry: false,
        placeholderData: (previous) => previous,
    });
    const loaded: PickerOption[] = (result.data?.options ?? []).map((option) => ({ value: option.value, label: option.label, hint: option.hint, group: option.group, facts: option.facts }));
    const options = loaded.length ? loaded : staticOptions(field);
    const failure = result.isError ? 'Could not reach the server' : (result.data?.error ?? null);
    const facts = reportFacts ? loaded.find((option) => option.value === chosen[0])?.facts ?? null : null;
    const factsKey = JSON.stringify(facts);
    useEffect(() => {
        if (reportFacts) onFacts(field.key, facts);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reportFacts, field.key, factsKey]);
    const required = 'required' in field && Boolean(field.required);
    const maxItems = 'maxItems' in field ? field.maxItems : undefined;

    if (typing) {
        return (
            <div className="grid gap-1.5">
                {multiple ? (
                    <TagInput value={chosen} onChange={(next) => set(field.key, next)} max={maxItems ?? 100} placeholder="Add…" emptyLabel="None" aria-label={field.label} />
                ) : (
                    <Input id={`${pluginId}-${field.key}`} aria-invalid={Boolean(error)} value={chosen[0] ?? ''} placeholder={field.type === 'text' ? placeholderFor(field) : undefined} maxLength={field.type === 'text' ? field.maxLength : undefined} onChange={(event) => set(field.key, event.target.value)} />
                )}
                <button type="button" className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => { setTyping(false); void result.refetch(); }}>Back to the list</button>
            </div>
        );
    }
    return (
        <div className="grid gap-1.5">
            <OptionPicker
                id={`${pluginId}-${field.key}`}
                options={options}
                loading={result.isFetching}
                value={chosen}
                multiple={multiple}
                max={maxItems}
                allowCustom={spec.allowCustom}
                invalid={Boolean(error)}
                placeholder={multiple ? 'Add…' : required ? 'Choose…' : 'Choose or leave empty'}
                clearLabel={required ? undefined : 'Clear'}
                onSearch={spec.search ? setQuery : undefined}
                onChange={(next) => set(field.key, multiple ? next : (next[0] ?? ''))}
                aria-label={field.label}
            />
            {failure ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" role="status">
                    <span className="text-amber-600 dark:text-amber-400">{failure}</span>
                    <button type="button" className="underline underline-offset-2" onClick={() => void result.refetch()}>Retry</button>
                    <button type="button" className="underline underline-offset-2" onClick={() => setTyping(true)}>Type a value</button>
                </div>
            ) : null}
            {!multiple ? <FactsLine facts={facts} /> : null}
        </div>
    );
}

/** A plain text or URL input with its placeholder, character counter, pattern hint and inline validation message. */
function TextControl({ id, field, value, error, set }: { id: string; field: Extract<PluginField, { type: 'text' | 'url' }>; value: string; error?: string; set: (value: string) => void }) {
    const rules = field.type === 'text' ? { type: 'text' as const, minLength: field.minLength, maxLength: field.maxLength, pattern: field.pattern, patternHint: field.patternHint } : { type: 'url' as const, httpsOnly: field.httpsOnly };
    const problem = error ?? localIssue(rules, value);
    const max = field.type === 'text' ? (field.maxLength ?? (field.multiline ? 20000 : undefined)) : undefined;
    const counter = counterText(value.length, field.type === 'text' ? field.maxLength : undefined);
    const format = field.type === 'text' && field.pattern && field.patternHint ? `Format: ${field.patternHint}` : null;
    const hint = (
        <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span>{[field.help, format].filter(Boolean).join(' · ')}</span>
            {counter ? <span className={cn('tabular-nums', max && value.length > max * 0.9 && 'text-amber-600 dark:text-amber-400')}>{counter}</span> : null}
        </span>
    );
    const multiline = field.type === 'text' && field.multiline;
    const placeholder = placeholderFor(field);
    return (
        <Field className={multiline ? 'md:col-span-2' : undefined} label={labelOf(field)} hint={hint} error={problem} htmlFor={id}>
            {multiline ? (
                <Textarea id={id} rows={7} maxLength={max} className="font-mono text-xs" aria-invalid={Boolean(problem)} placeholder={placeholder} value={value} onChange={(event) => set(event.target.value)} />
            ) : (
                <Input id={id} type={field.type === 'url' ? 'url' : 'text'} maxLength={max} aria-invalid={Boolean(problem)} placeholder={placeholder} value={value} onChange={(event) => set(event.target.value)} />
            )}
        </Field>
    );
}

/** Settings grouped under their headings in the order the plugin declared them; settings without a heading come first. */
export function groupFields(fields: PluginField[]): Array<{ title: string | null; fields: PluginField[] }> {
    const groups: Array<{ title: string | null; fields: PluginField[] }> = [];
    for (const field of fields) {
        const title = field.group ?? null;
        let group = groups.find((entry) => entry.title === title);
        if (!group) {
            group = { title, fields: [] };
            if (title === null) groups.unshift(group);
            else groups.push(group);
        }
        group.fields.push(field);
    }
    return groups;
}

/**
 * Every setting of a plugin as the control that fits its kind, under its group's heading, with the server's reason next to
 * a value it will not accept. The rules themselves are the manifest's: nothing here decides what is valid.
 */
export function PluginFields({
    plugin,
    values,
    set,
    errors,
    secrets,
    setSecrets,
    replacing,
    setReplacing,
    onClearSecret,
    clearing,
}: {
    plugin: FieldsOwner;
    values: FormValues;
    set: (key: string, value: ConfigValue | null) => void;
    errors: Record<string, string>;
    secrets: Record<string, string>;
    setSecrets: (next: Record<string, string>) => void;
    replacing: Record<string, boolean>;
    setReplacing: (next: Record<string, boolean>) => void;
    onClearSecret: (key: string) => void;
    clearing: boolean;
}) {
    const id = (field: PluginField) => `${plugin.id}-${field.key}`;
    // What the pickers know about the chosen model, by setting: other settings show or hide by it.
    const [facts, setFacts] = useState<Record<string, ModelFacts | null>>({});
    const onFacts = (key: string, next: ModelFacts | null) => setFacts((current) => (JSON.stringify(current[key] ?? null) === JSON.stringify(next) ? current : { ...current, [key]: next }));
    const modelKeys = new Set(plugin.fields.flatMap((field) => (field.needs ? [field.needs.field] : [])));
    const visible = plugin.fields.filter((field) => !field.needs || applicability(field.needs.capability, facts[field.needs.field]) !== 'hidden');
    const renderField = (field: PluginField): ReactNode => {
        const error = errors[field.key];
        const value = values[field.key];
        const spec = dynamicSpec(field);
        if (spec && (field.type === 'text' || field.type === 'list' || field.type === 'select' || field.type === 'multiselect')) {
            const wide = field.type === 'list' || field.type === 'multiselect';
            return (
                <Field key={field.key} className={wide ? 'md:col-span-2' : undefined} label={labelOf(field)} hint={field.help} error={error} htmlFor={id(field)}>
                    <DynamicField pluginId={plugin.id} field={field} spec={spec} value={value} set={set} error={error} reportFacts={modelKeys.has(field.key)} onFacts={onFacts} />
                </Field>
            );
        }
        switch (field.type) {
            case 'toggle':
                return <SwitchField key={field.key} checked={Boolean(value)} onChange={(next) => set(field.key, next)} label={field.label} hint={field.help} />;
            case 'select':
                return (
                    <Fragment key={field.key}>
                        <SelectField
                            label={labelOf(field)}
                            hint={error ? <span className="text-destructive" role="alert">{error}</span> : (field.options.find((option) => option.value === value)?.hint ?? field.help)}
                            value={String(value ?? '')}
                            options={(field.needs?.capability === 'reasoning' ? limitEfforts(field.options, facts[field.needs.field], field.default ?? 'default', String(value ?? '')) : field.options).map((option) => ({ value: option.value, label: option.label }))}
                            onChange={(next) => set(field.key, next)}
                        />
                    </Fragment>
                );
            case 'multiselect': {
                const chosen = Array.isArray(value) ? value : [];
                const count = field.minItems || field.maxItems ? ` (${[field.minItems ? `at least ${field.minItems}` : '', field.maxItems ? `at most ${field.maxItems}` : ''].filter(Boolean).join(', ')})` : '';
                return (
                    <Field key={field.key} className="md:col-span-2" label={labelOf(field)} hint={`${field.help ?? ''}${count}`.trim() || undefined} error={error}>
                        <CheckboxGroup
                            options={field.options.map((option) => ({ value: option.value, label: option.hint ? <span>{option.label}<span className="text-muted-foreground"> · {option.hint}</span></span> : option.label }))}
                            value={chosen}
                            onChange={(next) => set(field.key, next)}
                            maxHeight={260}
                        />
                    </Field>
                );
            }
            case 'number':
                return (
                    <NumberField
                        key={field.key}
                        label={labelOf(field)}
                        hint={field.help}
                        error={error}
                        value={typeof value === 'number' ? value : null}
                        onChange={(next) => set(field.key, next)}
                        min={field.min}
                        max={field.max}
                        step={field.step ?? 1}
                        unit={field.unit}
                        decimals={field.integer === false || !Number.isInteger(field.step ?? 1)}
                        // A setting with a default cannot be left empty; one without may be "not set".
                        inheritLabel={field.required || field.default !== undefined ? undefined : 'Not set'}
                    />
                );
            case 'list': {
                const pattern = compile(field.itemPattern);
                return (
                    <Field key={field.key} className="md:col-span-2" label={labelOf(field)} hint={field.help} error={error}>
                        <TagInput
                            value={Array.isArray(value) ? value : []}
                            onChange={(next) => set(field.key, next)}
                            suggestions={field.suggestions ?? []}
                            max={field.maxItems ?? 100}
                            placeholder="Add…"
                            emptyLabel="None"
                            validate={(text) => (text.length > (field.itemMaxLength ?? 200) ? `Too long (at most ${field.itemMaxLength ?? 200} characters)` : pattern && !pattern.test(text) ? (field.itemHint ?? 'Not in the expected format') : null)}
                            aria-label={field.label}
                        />
                    </Field>
                );
            }
            case 'text':
            case 'url':
                return <TextControl key={field.key} id={id(field)} field={field} value={String(value ?? '')} error={error} set={(next) => set(field.key, next)} />;
            case 'secret': {
                const state = plugin.secrets[field.key];
                const editing = !state?.set || replacing[field.key];
                return (
                    <Field key={field.key} label={labelOf(field)} hint={field.help} error={error} htmlFor={id(field)}>
                        {editing ? (
                            <Input id={id(field)} type="password" autoComplete="new-password" aria-invalid={Boolean(error)} placeholder={state?.set ? 'Type a new value to replace it' : 'Not set'} value={secrets[field.key] ?? ''} onChange={(event) => setSecrets({ ...secrets, [field.key]: event.target.value })} />
                        ) : (
                            <div className="flex flex-wrap items-center gap-2">
                                <StatusBadge tone="ok">{state?.source === 'env' ? 'Set by the server environment' : 'Stored, write-only'}</StatusBadge>
                                <Button type="button" size="sm" variant="outline" onClick={() => setReplacing({ ...replacing, [field.key]: true })}>Replace</Button>
                                {state?.source === 'dashboard' ? <LoadingButton type="button" size="sm" variant="destructive" loading={clearing} onClick={() => onClearSecret(field.key)}>Remove</LoadingButton> : null}
                            </div>
                        )}
                    </Field>
                );
            }
        }
    };

    // A setting that only some models support, shown while that is not confirmed, says so.
    const render = (field: PluginField): ReactNode => {
        const node = renderField(field);
        if (!field.needs || applicability(field.needs.capability, facts[field.needs.field]) !== 'unconfirmed') return node;
        return (
            <div key={field.key} className="grid content-start gap-1">
                {node}
                <p className="text-xs text-muted-foreground">Not confirmed for this model: {field.needs.capability} support is not known, so it may be ignored.</p>
            </div>
        );
    };

    return (
        <div className="grid gap-6">
            {groupFields(visible).map((group) => (
                <section key={group.title ?? 'general'} className="grid gap-3">
                    {group.title ? <h3 className="border-b pb-1 text-sm font-semibold tracking-tight">{group.title}</h3> : null}
                    <div className="grid gap-4 md:grid-cols-2">{group.fields.map(render)}</div>
                </section>
            ))}
        </div>
    );
}
