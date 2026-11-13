import { useEffect, useId, useMemo, useState } from 'react';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@n0safe-labs/ui/components/shadcn/command';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Spinner } from '@/components/app/kit';
import { filterOptions, groupOptions, withStored, type PickerOption } from '@/lib/field-options';
import { cn } from '@/lib/utils';

const MAX_SHOWN = 200;

/**
 * A searchable picker over a list that is loaded at run time: single value or several (chips). It shows a loading row, keeps
 * stored values the list lacks visible as "custom", lists options under their group headings with their hints, and
 * lets the person type a value that is not listed when that is allowed.
 */
export function OptionPicker({
    options,
    loading,
    value,
    multiple,
    onChange,
    onSearch,
    allowCustom = true,
    placeholder = 'Choose…',
    clearLabel,
    disabled,
    invalid,
    max,
    id,
    'aria-label': ariaLabel,
}: {
    options: PickerOption[];
    loading?: boolean;
    value: string[];
    multiple?: boolean;
    onChange: (value: string[]) => void;
    /** Server-side search: called (debounced) with what is typed. */
    onSearch?: (query: string) => void;
    allowCustom?: boolean;
    placeholder?: string;
    clearLabel?: string;
    disabled?: boolean;
    invalid?: boolean;
    max?: number;
    id?: string;
    'aria-label'?: string;
}) {
    const generated = useId();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    useEffect(() => {
        if (!onSearch) return;
        const timer = setTimeout(() => onSearch(query.trim()), 300);
        return () => clearTimeout(timer);
    }, [query, onSearch]);

    const all = useMemo(() => withStored(options, value), [options, value]);
    const shown = useMemo(() => filterOptions(all, query).slice(0, MAX_SHOWN), [all, query]);
    const groups = useMemo(() => groupOptions(shown), [shown]);
    const typed = query.trim();
    const custom = allowCustom && typed && !all.some((option) => option.value.toLowerCase() === typed.toLowerCase()) ? typed : null;
    const atLimit = Boolean(multiple && max && value.length >= max);

    const pick = (next: string) => {
        if (multiple) {
            onChange(value.includes(next) ? value.filter((entry) => entry !== next) : atLimit ? value : [...value, next]);
            setQuery('');
        } else {
            onChange(next ? [next] : []);
            setOpen(false);
            setQuery('');
        }
    };
    const chosen = all.find((option) => option.value === value[0]);

    const trigger = (
        <PopoverTrigger asChild>
            <Button
                id={id ?? generated}
                type="button"
                variant="outline"
                role="combobox"
                aria-expanded={open}
                aria-invalid={invalid}
                aria-label={ariaLabel}
                disabled={disabled || (multiple && atLimit)}
                className={cn('w-full min-w-0 justify-between font-normal', (multiple ? true : !value[0]) && 'text-muted-foreground', invalid && 'border-destructive')}
            >
                <span className="flex min-w-0 items-center gap-2">
                    {multiple ? <span className="truncate">{atLimit ? `Limit of ${max} reached` : placeholder}</span> : (
                        <>
                            <span className="min-w-0 truncate">{value[0] ? (chosen?.label ?? value[0]) : placeholder}</span>
                            {chosen?.custom ? <Badge variant="outline" className="shrink-0 text-[10px] font-normal">custom</Badge> : null}
                        </>
                    )}
                </span>
                {loading ? <Spinner className="size-3.5 shrink-0" /> : <ChevronsUpDownIcon className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />}
            </Button>
        </PopoverTrigger>
    );

    return (
        <div className="grid gap-1.5">
            {multiple && value.length ? (
                <div className="flex flex-wrap gap-1.5" role="list" aria-label={ariaLabel}>
                    {value.map((entry) => {
                        const listed = options.some((option) => option.value === entry);
                        return (
                            <Badge key={entry} variant="secondary" role="listitem" className="max-w-full gap-1 pr-1 font-mono text-xs font-normal" title={listed ? undefined : 'Not in the list the plugin offers'}>
                                <span className="min-w-0 truncate">{entry}</span>
                                {!listed && !loading ? <span className="text-[10px] text-muted-foreground">custom</span> : null}
                                <button type="button" disabled={disabled} aria-label={`Remove ${entry}`} className="rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onChange(value.filter((other) => other !== entry))}>
                                    <XIcon className="size-3" aria-hidden="true" />
                                </button>
                            </Badge>
                        );
                    })}
                </div>
            ) : null}
            <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery(''); }}>
                {trigger}
                <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
                    <Command shouldFilter={false}>
                        <CommandInput value={query} onValueChange={setQuery} placeholder={allowCustom ? 'Search or type a value' : 'Search'} />
                        <CommandList>
                            {loading ? <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground"><Spinner className="size-3.5" />Loading…</div> : null}
                            {!loading && !shown.length && !custom ? <CommandEmpty>Nothing found</CommandEmpty> : null}
                            {clearLabel && !multiple && value[0] ? (
                                <CommandGroup>
                                    <CommandItem value="__clear__" onSelect={() => pick('')}><XIcon className="opacity-60" aria-hidden="true" />{clearLabel}</CommandItem>
                                </CommandGroup>
                            ) : null}
                            {custom ? (
                                <CommandGroup>
                                    <CommandItem value={`__custom__${custom}`} onSelect={() => pick(custom)}><PlusIcon className="opacity-60" aria-hidden="true" />Use “{custom}”</CommandItem>
                                </CommandGroup>
                            ) : null}
                            {groups.map((group) => (
                                <CommandGroup key={group.title ?? 'all'} heading={group.title ?? undefined}>
                                    {group.options.map((option) => (
                                        <CommandItem key={option.value} value={option.value} onSelect={() => pick(option.value)}>
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate">{option.label}{option.custom ? <span className="ml-2 text-[10px] text-muted-foreground">custom</span> : null}</span>
                                                {option.hint ? <span className="block truncate text-xs text-muted-foreground">{option.hint}</span> : null}
                                            </span>
                                            {value.includes(option.value) ? <CheckIcon aria-hidden="true" /> : null}
                                        </CommandItem>
                                    ))}
                                </CommandGroup>
                            ))}
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
        </div>
    );
}
