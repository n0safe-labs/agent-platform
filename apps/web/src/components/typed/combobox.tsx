import { useId, useMemo, useState, type ReactNode } from 'react';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@n0safe-labs/ui/components/shadcn/command';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { cn } from '@/lib/utils';

export interface ComboOption {
    value: string;
    /** What is shown; defaults to the value. */
    label?: ReactNode;
    /** A short explanation under the label. */
    hint?: string;
}

const MAX_SHOWN = 100;

/**
 * A searchable picker: choose from a list, and (when allowed) use a value that is not in it. It replaces a text box
 * where the right answer is usually one of a few known things (a project, a repository, a label), so people pick
 * instead of typing and cannot mistype what exists.
 */
export function Combobox({
    value,
    onChange,
    options,
    placeholder = 'Choose…',
    searchPlaceholder = 'Search…',
    allowCustom = false,
    customLabel = (text: string) => `Use “${text}”`,
    emptyText = 'Nothing found',
    clearLabel,
    disabled,
    size = 'default',
    className,
    id,
    'aria-label': ariaLabel,
}: {
    value: string;
    onChange: (value: string) => void;
    options: ComboOption[];
    placeholder?: string;
    searchPlaceholder?: string;
    /** Let the person use a value that is not in the list. */
    allowCustom?: boolean;
    customLabel?: (text: string) => string;
    emptyText?: string;
    /** Offer a way back to "nothing chosen" with this label. */
    clearLabel?: string;
    disabled?: boolean;
    size?: 'default' | 'sm';
    className?: string;
    id?: string;
    'aria-label'?: string;
}) {
    const generated = useId();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const chosen = options.find((option) => option.value === value);
    const needle = query.trim().toLowerCase();
    const shown = useMemo(() => {
        const list = needle ? options.filter((option) => option.value.toLowerCase().includes(needle) || (typeof option.label === 'string' && option.label.toLowerCase().includes(needle))) : options;
        return list.slice(0, MAX_SHOWN);
    }, [options, needle]);
    const custom = allowCustom && query.trim() && !options.some((option) => option.value.toLowerCase() === needle) ? query.trim() : null;

    const pick = (next: string) => {
        onChange(next);
        setOpen(false);
        setQuery('');
    };

    return (
        <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery(''); }}>
            <PopoverTrigger asChild>
                <Button
                    id={id ?? generated}
                    type="button"
                    variant="outline"
                    size={size}
                    role="combobox"
                    aria-expanded={open}
                    aria-label={ariaLabel}
                    disabled={disabled}
                    className={cn('w-full min-w-0 justify-between font-normal', !value && 'text-muted-foreground', className)}
                >
                    <span className="min-w-0 truncate">{value ? (chosen?.label ?? value) : placeholder}</span>
                    <ChevronsUpDownIcon className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-56 p-0">
                {/* Filtering is done here, so the "use what I typed" row is always offered. */}
                <Command shouldFilter={false}>
                    <CommandInput value={query} onValueChange={setQuery} placeholder={searchPlaceholder} />
                    <CommandList>
                        {!shown.length && !custom ? <CommandEmpty>{emptyText}</CommandEmpty> : null}
                        <CommandGroup>
                            {clearLabel && value ? (
                                <CommandItem value="__clear__" onSelect={() => pick('')}>
                                    <XIcon className="opacity-60" aria-hidden="true" />{clearLabel}
                                </CommandItem>
                            ) : null}
                            {custom ? (
                                <CommandItem value={`__custom__${custom}`} onSelect={() => pick(custom)}>
                                    <PlusIcon className="opacity-60" aria-hidden="true" />{customLabel(custom)}
                                </CommandItem>
                            ) : null}
                            {shown.map((option) => (
                                <CommandItem key={option.value} value={option.value} onSelect={() => pick(option.value)}>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate">{option.label ?? option.value}</span>
                                        {option.hint ? <span className="block truncate text-xs text-muted-foreground">{option.hint}</span> : null}
                                    </span>
                                    {option.value === value ? <CheckIcon aria-hidden="true" /> : null}
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}
