import type { ReactNode } from 'react';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field } from '@/components/app/kit';

/** Label, hint and error around one input; the shared TextField has no error slot. */
export function ErrorTextField({ label, hint, error, value, onChange, placeholder, className }: {
    label: ReactNode;
    hint?: ReactNode;
    error?: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    className?: string;
}) {
    return (
        <Field label={label} hint={hint} error={error} className={className}>
            <Input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} aria-invalid={Boolean(error)} />
        </Field>
    );
}
