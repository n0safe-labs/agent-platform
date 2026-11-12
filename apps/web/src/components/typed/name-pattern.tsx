import { useId, useState } from 'react';
import { Field, SelectField } from '@/components/app/kit';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { NAME_MODES, composeName, parseName, type NameMode } from '@/lib/typed-patterns';
import { Combobox, type ComboOption } from './combobox';

/**
 * A name pattern as a builder: pick how it matches (anything, exactly, starts with…) and which name, instead of typing
 * wildcards. The composed pattern is shown, and an existing one is read back into the same controls.
 */
export function NamePattern({
    label,
    hint,
    value,
    onChange,
    suggestions = [],
    valueLabel = 'Name',
    allowAny = true,
    emptyMeans = 'any',
    disabled,
}: {
    label?: string;
    hint?: React.ReactNode;
    value: string;
    onChange: (pattern: string) => void;
    suggestions?: ComboOption[] | string[];
    valueLabel?: string;
    /** Offer "Anything" (a pattern of *). */
    allowAny?: boolean;
    /** What an empty pattern shows as: an optional condition means "any"; a required one starts at "exactly" with nothing chosen. */
    emptyMeans?: 'any' | 'exact';
    disabled?: boolean;
}) {
    const id = useId();
    const parsed = value.trim() === '' && emptyMeans === 'exact' ? { mode: 'exact' as NameMode, value: '' } : parseName(value);
    // Keep the mode the person picked even while its value is still empty (an empty "Starts with" is just "*").
    const [mode, setMode] = useState<NameMode>(parsed.mode === 'any' && !allowAny ? 'exact' : parsed.mode);
    const [text, setText] = useState(parsed.value);
    const options: ComboOption[] = suggestions.map((entry) => (typeof entry === 'string' ? { value: entry } : entry));
    const modes = NAME_MODES.filter((entry) => allowAny || entry.value !== 'any');
    const apply = (nextMode: NameMode, nextText: string) => {
        setMode(nextMode);
        setText(nextText);
        onChange(composeName(nextMode, nextText));
    };
    const needsValue = mode !== 'any';
    return (
        <Field label={label} hint={hint} htmlFor={id}>
            <div className="grid gap-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
                <SelectField
                    small
                    value={mode}
                    disabled={disabled}
                    options={[...modes.map((entry) => ({ value: entry.value, label: entry.label })), ...(mode === 'custom' ? [{ value: 'custom' as NameMode, label: 'Custom pattern' }] : [])]}
                    onChange={(next) => next && apply(next, next === 'any' ? '' : text)}
                />
                {mode === 'custom' ? (
                    <Input id={id} value={text} disabled={disabled} spellCheck={false} className="font-mono" onChange={(event) => apply('custom', event.target.value)} />
                ) : needsValue ? (
                    <Combobox
                        id={id}
                        value={text}
                        disabled={disabled}
                        options={options}
                        allowCustom
                        placeholder={`${valueLabel}…`}
                        searchPlaceholder={`Search or type a ${valueLabel.toLowerCase()}`}
                        onChange={(next) => apply(mode, next)}
                    />
                ) : (
                    <p className="flex h-7 items-center text-sm text-muted-foreground">Every one</p>
                )}
            </div>
            <p className="text-xs text-muted-foreground">Matches <code className="rounded bg-muted px-1 font-mono">{composeName(mode, text) || '(nothing yet)'}</code></p>
        </Field>
    );
}
