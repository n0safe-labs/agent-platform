import { useEffect, useId, useState } from 'react';
import { MinusIcon, PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field } from '@/components/app/kit';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * A number with steppers, limits and a unit. It accepts only digits while typing, keeps what is typed until the person
 * leaves the box (so "1" on the way to "120" is not clamped to the minimum), and then fits it to the limits. With
 * `inheritLabel` the value may be empty, meaning "use the setting above".
 */
export function NumberField({
    label,
    hint,
    value,
    onChange,
    min,
    max,
    step = 1,
    unit,
    inheritLabel,
    decimals = false,
    error,
    disabled,
    className,
}: {
    label?: string;
    hint?: React.ReactNode;
    value: number | null;
    onChange: (value: number | null) => void;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    /** Allow "no value" and show this as its placeholder (for example "Inherit"). */
    inheritLabel?: string;
    /** Allow fractions (a temperature of 0.3). Whole numbers only otherwise. */
    decimals?: boolean;
    error?: React.ReactNode;
    disabled?: boolean;
    className?: string;
}) {
    const id = useId();
    const [text, setText] = useState(value === null ? '' : String(value));
    useEffect(() => setText(value === null ? '' : String(value)), [value]);

    const commit = (raw: string) => {
        if (!raw.trim()) {
            if (inheritLabel) onChange(null);
            else setText(value === null ? '' : String(value));
            return;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
            setText(value === null ? '' : String(value));
            return;
        }
        const next = clamp(decimals ? Math.round(parsed * 1000) / 1000 : Math.round(parsed), min, max);
        setText(String(next));
        onChange(next);
    };
    // Floating-point steps (0.1 + 0.2) are rounded so the box never shows 0.30000000000000004.
    const bump = (direction: 1 | -1) => commit(String(clamp(Math.round(((value ?? (direction === 1 ? min - step : min)) + direction * step) * 1000) / 1000, min, max)));

    return (
        <Field label={label} hint={hint} error={error} htmlFor={id} className={className}>
            <div className="flex items-center gap-1.5">
                <Button type="button" variant="outline" size="icon" disabled={disabled || (value !== null && value <= min)} aria-label="Decrease" onClick={() => bump(-1)}><MinusIcon /></Button>
                <div className="relative min-w-0 flex-1">
                    <Input
                        id={id}
                        inputMode={decimals ? 'decimal' : 'numeric'}
                        aria-invalid={Boolean(error)}
                        disabled={disabled}
                        value={text}
                        placeholder={inheritLabel ?? String(min)}
                        aria-describedby={undefined}
                        className={unit ? 'pr-14 text-right tabular-nums' : 'text-right tabular-nums'}
                        onChange={(event) => setText(event.target.value.replace(decimals ? /[^0-9.]/g : /[^0-9]/g, ''))}
                        onBlur={() => commit(text)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') commit(text);
                            if (event.key === 'ArrowUp') { event.preventDefault(); bump(1); }
                            if (event.key === 'ArrowDown') { event.preventDefault(); bump(-1); }
                        }}
                    />
                    {unit ? <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-muted-foreground">{unit}</span> : null}
                </div>
                <Button type="button" variant="outline" size="icon" disabled={disabled || (value !== null && value >= max)} aria-label="Increase" onClick={() => bump(1)}><PlusIcon /></Button>
                {inheritLabel && value !== null ? <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Back to ${inheritLabel.toLowerCase()}`} title={inheritLabel} onClick={() => onChange(null)}><XIcon /></Button> : null}
            </div>
        </Field>
    );
}
