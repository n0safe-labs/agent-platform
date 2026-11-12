import { useState } from 'react';
import { PlusIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Combobox, type ComboOption } from './combobox';

/**
 * A list of values as removable chips, added by picking from suggestions or by typing a new one. A value is
 * normalised and checked before it is added, and the reason is shown when it is refused.
 */
export function TagInput({
    value,
    onChange,
    suggestions = [],
    placeholder = 'Add…',
    searchPlaceholder,
    normalize = (text: string) => text.trim(),
    validate,
    max = 100,
    disabled,
    emptyLabel = 'None',
    allowCustom = true,
    'aria-label': ariaLabel,
}: {
    value: string[];
    onChange: (value: string[]) => void;
    suggestions?: ComboOption[] | string[];
    placeholder?: string;
    searchPlaceholder?: string;
    normalize?: (text: string) => string;
    /** A reason the value cannot be added, or null. */
    validate?: (text: string) => string | null;
    max?: number;
    disabled?: boolean;
    /** Shown when the list is empty. */
    emptyLabel?: string;
    allowCustom?: boolean;
    'aria-label'?: string;
}) {
    const [problem, setProblem] = useState<string | null>(null);
    const options: ComboOption[] = suggestions.map((entry) => (typeof entry === 'string' ? { value: entry } : entry)).filter((option) => !value.includes(option.value));
    const add = (raw: string) => {
        const text = normalize(raw);
        if (!text) return;
        const reason = validate?.(text) ?? (value.some((entry) => entry.toLowerCase() === text.toLowerCase()) ? 'Already in the list' : null);
        if (reason) {
            setProblem(reason);
            return;
        }
        setProblem(null);
        onChange([...value, text]);
    };
    return (
        <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5" role="list" aria-label={ariaLabel}>
                {value.length ? (
                    value.map((entry) => (
                        <Badge key={entry} variant="secondary" role="listitem" className="max-w-full gap-1 pr-1 font-mono text-xs font-normal">
                            <span className="min-w-0 truncate">{entry}</span>
                            <button
                                type="button"
                                disabled={disabled}
                                aria-label={`Remove ${entry}`}
                                className="rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
                                onClick={() => onChange(value.filter((other) => other !== entry))}
                            >
                                <XIcon className="size-3" aria-hidden="true" />
                            </button>
                        </Badge>
                    ))
                ) : (
                    <span className="text-xs text-muted-foreground">{emptyLabel}</span>
                )}
                {value.length < max ? (
                    <div className="w-40">
                        <Combobox
                            size="sm"
                            value=""
                            disabled={disabled}
                            options={options}
                            allowCustom={allowCustom}
                            placeholder={placeholder}
                            searchPlaceholder={searchPlaceholder ?? (allowCustom ? 'Search or type a new one' : 'Search')}
                            customLabel={(text) => `Add “${text}”`}
                            onChange={add}
                            aria-label={placeholder}
                        />
                    </div>
                ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><PlusIcon className="size-3" aria-hidden="true" />Limit of {max} reached</span>
                )}
            </div>
            {problem ? <p className="text-xs text-destructive" role="alert">{problem}</p> : null}
        </div>
    );
}
