import { Fragment, type ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { CheckboxGroup, Field, LoadingButton, SelectField, StatusBadge, SwitchField, TextField } from '@/components/app/kit';
import { NumberField } from '@/components/typed/number-field';
import { TagInput } from '@/components/typed/tag-input';
import type { Plugin } from './plugin-card';

export type ConfigValue = string | number | boolean | string[];
/** What the form holds: unset numbers are null, unset lists are empty. */
export type FormValues = Record<string, ConfigValue | null | undefined>;
type PluginField = Plugin['fields'][number];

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
    plugin: Plugin;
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
    const render = (field: PluginField): ReactNode => {
        const error = errors[field.key];
        const value = values[field.key];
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
                            options={field.options.map((option) => ({ value: option.value, label: option.label }))}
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
                if (field.multiline) {
                    return (
                        <Field key={field.key} className="md:col-span-2" label={labelOf(field)} hint={field.help} error={error} htmlFor={id(field)}>
                            <Textarea id={id(field)} rows={7} maxLength={field.maxLength ?? 20000} className="font-mono text-xs" aria-invalid={Boolean(error)} value={String(value ?? '')} onChange={(event) => set(field.key, event.target.value)} />
                        </Field>
                    );
                }
                return <TextField key={field.key} label={labelOf(field)} hint={error ? <span className="text-destructive" role="alert">{error}</span> : field.help} type="text" maxLength={field.maxLength} aria-invalid={Boolean(error)} value={String(value ?? '')} placeholder={field.default} onChange={(next) => set(field.key, next)} />;
            case 'url':
                return <TextField key={field.key} label={labelOf(field)} hint={error ? <span className="text-destructive" role="alert">{error}</span> : field.help} type="url" aria-invalid={Boolean(error)} value={String(value ?? '')} placeholder={field.default} onChange={(next) => set(field.key, next)} />;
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

    return (
        <div className="grid gap-6">
            {groupFields(plugin.fields).map((group) => (
                <section key={group.title ?? 'general'} className="grid gap-3">
                    {group.title ? <h3 className="border-b pb-1 text-sm font-semibold tracking-tight">{group.title}</h3> : null}
                    <div className="grid gap-4 md:grid-cols-2">{group.fields.map(render)}</div>
                </section>
            ))}
        </div>
    );
}
