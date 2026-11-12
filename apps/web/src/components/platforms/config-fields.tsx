import { useId, useState } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, TextField, toast } from '@/components/app/kit';
import { SecretFileField } from '@/components/secret-file-field';
import type { ConfigField } from './types';

/** 24 random bytes as hex: a shared secret the operator copies to the other side. */
const randomSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** One field of a plugin-declared form (connect / rotate). Toggles and selects are not used by those forms. */
export function ConfigFieldInput({ field, value, onChange, disabled, labelPrefix = '' }: { field: ConfigField; value: string; onChange: (value: string) => void; disabled?: boolean; labelPrefix?: string }) {
    const id = useId();
    const [revealed, setRevealed] = useState(false);
    if (field.type === 'toggle' || field.type === 'select') return null;
    const label = `${labelPrefix}${field.label}${field.required ? ' *' : ''}`;
    const multiline = 'multiline' in field && field.multiline;

    if (multiline && field.type === 'secret') {
        return <SecretFileField label={`${labelPrefix}${field.label}`} help={field.help} required={field.required} disabled={disabled} value={value} onChange={onChange} />;
    }
    if (field.type === 'secret' && 'generate' in field && field.generate) {
        return (
            <Field label={label} hint={field.help} htmlFor={id}>
                <div className="flex flex-wrap gap-2">
                    <Input id={id} className="min-w-40 flex-1 font-mono text-xs" type={revealed ? 'text' : 'password'} value={value} disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
                    <Button type="button" variant="outline" disabled={disabled} onClick={() => { onChange(randomSecret()); setRevealed(true); }}>Generate</Button>
                    <Button type="button" variant="outline" disabled={disabled || !value} onClick={() => { void navigator.clipboard?.writeText(value); toast.success('Copied'); }}>Copy</Button>
                </div>
            </Field>
        );
    }
    if (multiline) {
        return (
            <Field label={label} hint={field.help} htmlFor={id}>
                <Textarea id={id} rows={6} className="font-mono text-xs" value={value} disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />
            </Field>
        );
    }
    return <TextField label={label} hint={field.help} type={field.type === 'secret' ? 'password' : 'text'} value={value} disabled={disabled} autoComplete="off" spellCheck={false} onChange={onChange} />;
}

/** True when a required field of the form is still empty. */
export const isMissing = (fields: ConfigField[], values: Record<string, string>) =>
    fields.some((field) => field.type !== 'toggle' && field.required && !(values[field.key] ?? '').trim());
