import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronsUpDownIcon, XIcon } from 'lucide-react';
import type { AnswerValue, Question } from '@agent-platform/api-contracts';
import { SelectField } from '@/components/app/kit';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@n0safe-labs/ui/components/shadcn/command';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { RadioGroup, RadioGroupItem } from '@n0safe-labs/ui/components/shadcn/radio-group';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { cn } from '@/lib/utils';
import { HtmlFrame } from './html-frame';

export interface ControlProps {
    question: Question;
    value: AnswerValue | undefined;
    onChange: (value: AnswerValue | undefined) => void;
    disabled?: boolean;
    /** Id of the element that describes the control (the error), for assistive technology. */
    describedBy?: string;
    invalid?: boolean;
}

const optionLabel = (question: Question, value: string) => question.options?.find((option) => option.value === value)?.label ?? value;
const asString = (value: AnswerValue | undefined) => (typeof value === 'string' ? value : value === undefined || Array.isArray(value) ? '' : String(value));
const asList = (value: AnswerValue | undefined): string[] => (Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : []);

// ---------------------------------------------------------------------------------------------------------- text

function TextControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const common = { 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined, disabled, placeholder: question.placeholder, maxLength: question.maxLength };
    if (question.type === 'text') return <Input {...common} value={asString(value)} onChange={(event) => onChange(event.target.value || undefined)} />;
    return (
        <div className="grid gap-1.5">
            {question.type === 'code' && question.language ? <Badge variant="outline" className="w-fit font-mono text-[11px]">{question.language}</Badge> : null}
            <Textarea
                {...common}
                value={asString(value)}
                spellCheck={question.type === 'code' ? false : undefined}
                className={cn('min-h-24 bg-background', question.type === 'code' && 'font-mono text-xs')}
                onChange={(event) => onChange(event.target.value || undefined)}
            />
        </div>
    );
}

// ---------------------------------------------------------------------------------------------------- single choice

function SingleControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const options = question.options ?? [];
    const style = question.style ?? (options.length <= 5 ? 'radio' : 'select');
    const current = asString(value);
    if (style === 'select') {
        return <SelectField<string> value={current} options={options.map((option) => ({ value: option.value, label: option.label ?? option.value }))} onChange={(next) => onChange(next || undefined)} disabled={disabled} />;
    }
    if (style === 'cards') {
        return (
            <div role="radiogroup" aria-describedby={describedBy} aria-invalid={invalid || undefined} className="grid gap-2 sm:grid-cols-2">
                {options.map((option) => (
                    <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={current === option.value}
                        disabled={disabled}
                        onClick={() => onChange(option.value)}
                        className={cn('rounded-lg border p-3 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50', current === option.value ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50')}
                    >
                        <span className="flex items-center justify-between gap-2 font-medium">
                            {option.label ?? option.value}
                            {current === option.value ? <CheckIcon className="size-4 text-primary" aria-hidden="true" /> : null}
                        </span>
                        {option.description ? <span className="mt-0.5 block text-xs text-muted-foreground">{option.description}</span> : null}
                    </button>
                ))}
            </div>
        );
    }
    return (
        <RadioGroup value={current} onValueChange={(next) => onChange(next)} disabled={disabled} aria-describedby={describedBy} aria-invalid={invalid || undefined} className="grid gap-2">
            {options.map((option) => <RadioOption key={option.value} value={option.value} label={option.label ?? option.value} description={option.description} />)}
        </RadioGroup>
    );
}

function RadioOption({ value, label, description }: { value: string; label: string; description?: string }) {
    const id = useId();
    return (
        <div className="flex items-start gap-2">
            <RadioGroupItem id={id} value={value} className="mt-0.5" />
            <Label htmlFor={id} className="grid gap-0.5 font-normal">
                <span className="font-medium">{label}</span>
                {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
            </Label>
        </div>
    );
}

// ----------------------------------------------------------------------------------------------------- multi choice

function MultiControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const picked = asList(value);
    const max = question.max;
    const toggle = (option: string, on: boolean) => {
        const next = on ? [...picked, option] : picked.filter((entry) => entry !== option);
        onChange(next.length ? next : undefined);
    };
    return (
        <div role="group" aria-describedby={describedBy} aria-invalid={invalid || undefined} className="grid gap-2">
            {(question.options ?? []).map((option) => (
                <MultiOption
                    key={option.value}
                    label={option.label ?? option.value}
                    description={option.description}
                    checked={picked.includes(option.value)}
                    disabled={disabled || (max !== undefined && picked.length >= max && !picked.includes(option.value))}
                    onChange={(on) => toggle(option.value, on)}
                />
            ))}
            {question.min !== undefined || max !== undefined ? (
                <p className="text-xs text-muted-foreground">
                    {question.min !== undefined && max !== undefined ? `Choose ${question.min} to ${max}` : question.min !== undefined ? `Choose at least ${question.min}` : `Choose at most ${max}`} · {picked.length} chosen
                </p>
            ) : null}
        </div>
    );
}

function MultiOption({ label, description, checked, disabled, onChange }: { label: string; description?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
    const id = useId();
    return (
        <div className="flex items-start gap-2">
            <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(on) => onChange(on === true)} className="mt-0.5" />
            <Label htmlFor={id} className="grid gap-0.5 font-normal">
                <span className="font-medium">{label}</span>
                {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
            </Label>
        </div>
    );
}

// ------------------------------------------------------------------------------------------------------ autocomplete

function AutocompleteControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const options = question.options ?? [];
    const picked = asList(value);
    const multiple = question.multiple === true;
    const typed = search.trim();
    const canAdd = question.allowCustom === true && typed.length > 0 && !options.some((option) => option.value.toLowerCase() === typed.toLowerCase()) && !picked.includes(typed);

    const pick = (next: string) => {
        if (multiple) onChange(picked.includes(next) ? picked.filter((entry) => entry !== next) : [...picked, next]);
        else {
            onChange(next);
            setOpen(false);
        }
        setSearch('');
    };
    const remove = (entry: string) => {
        const next = picked.filter((item) => item !== entry);
        onChange(next.length ? next : undefined);
    };

    return (
        <div className="grid gap-2">
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-describedby={describedBy} aria-invalid={invalid || undefined} disabled={disabled} className="w-full justify-between font-normal">
                        <span className={cn('truncate', !picked.length && 'text-muted-foreground')}>{multiple ? (picked.length ? `${picked.length} chosen` : question.placeholder ?? 'Search…') : picked[0] ? optionLabel(question, picked[0]) : (question.placeholder ?? 'Search…')}</span>
                        <ChevronsUpDownIcon className="opacity-50" aria-hidden="true" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
                    <Command>
                        <CommandInput placeholder="Type to search…" value={search} onValueChange={setSearch} />
                        <CommandList>
                            <CommandEmpty>{question.allowCustom ? 'Press Enter to add what you typed.' : 'Nothing matches.'}</CommandEmpty>
                            <CommandGroup>
                                {canAdd ? <CommandItem value={`__add__${typed}`} onSelect={() => pick(typed)}>Add “{typed}”</CommandItem> : null}
                                {options.map((option) => (
                                    <CommandItem key={option.value} value={`${option.label ?? option.value} ${option.value}`} onSelect={() => pick(option.value)}>
                                        <CheckIcon className={cn('size-4', picked.includes(option.value) ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
                                        <span className="grid">
                                            <span>{option.label ?? option.value}</span>
                                            {option.description ? <span className="text-xs text-muted-foreground">{option.description}</span> : null}
                                        </span>
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
            {multiple && picked.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Chosen">
                    {picked.map((entry) => (
                        <li key={entry}>
                            <Badge variant="secondary" className="gap-1 pr-1">
                                {optionLabel(question, entry)}
                                <button type="button" aria-label={`Remove ${optionLabel(question, entry)}`} disabled={disabled} onClick={() => remove(entry)} className="rounded-sm outline-none hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring">
                                    <XIcon className="size-3" aria-hidden="true" />
                                </button>
                            </Badge>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

// -------------------------------------------------------------------------------- yes/no, confirm, number, scale, date

function BooleanControl({ value, onChange, disabled, describedBy, invalid }: ControlProps) {
    return (
        <ToggleGroup type="single" variant="outline" value={value === true ? 'yes' : value === false ? 'no' : ''} onValueChange={(next) => onChange(next === '' ? undefined : next === 'yes')} disabled={disabled} aria-describedby={describedBy} aria-invalid={invalid || undefined}>
            <ToggleGroupItem value="yes" className="px-4">Yes</ToggleGroupItem>
            <ToggleGroupItem value="no" className="px-4">No</ToggleGroupItem>
        </ToggleGroup>
    );
}

function ConfirmControl({ value, onChange, disabled, describedBy, invalid }: ControlProps) {
    return (
        <div role="group" aria-describedby={describedBy} aria-invalid={invalid || undefined} className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled} variant={value === true ? 'default' : 'outline'} aria-pressed={value === true} onClick={() => onChange(true)}><CheckIcon aria-hidden="true" /> Approve</Button>
            <Button type="button" disabled={disabled} variant={value === false ? 'destructive' : 'outline'} aria-pressed={value === false} onClick={() => onChange(false)}><XIcon aria-hidden="true" /> Decline</Button>
        </div>
    );
}

function NumberControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    return (
        <div className="flex items-center gap-2">
            <Input
                type="number"
                inputMode="decimal"
                className="max-w-40"
                min={question.min}
                max={question.max}
                step={question.step}
                placeholder={question.placeholder}
                disabled={disabled}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                value={typeof value === 'number' ? String(value) : ''}
                onChange={(event) => onChange(event.target.value === '' ? undefined : Number(event.target.value))}
            />
            {question.unit ? <span className="text-sm text-muted-foreground">{question.unit}</span> : null}
        </div>
    );
}

function ScaleControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const min = Math.round(question.min ?? 1);
    const max = Math.max(min, Math.round(question.max ?? 5));
    const steps = Array.from({ length: Math.min(11, max - min + 1) }, (_, index) => min + index);
    return (
        <div className="grid gap-1.5">
            <ToggleGroup type="single" variant="outline" value={typeof value === 'number' ? String(value) : ''} onValueChange={(next) => onChange(next === '' ? undefined : Number(next))} disabled={disabled} aria-describedby={describedBy} aria-invalid={invalid || undefined} className="flex-wrap">
                {steps.map((step) => <ToggleGroupItem key={step} value={String(step)} aria-label={String(step)} className="min-w-10">{step}</ToggleGroupItem>)}
            </ToggleGroup>
            {question.labels ? (
                <p className="flex justify-between text-xs text-muted-foreground"><span>{question.labels[0]}</span><span>{question.labels[1]}</span></p>
            ) : null}
        </div>
    );
}

function DateControl({ value, onChange, disabled, describedBy, invalid }: ControlProps) {
    return <Input type="date" className="max-w-44" value={asString(value)} disabled={disabled} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value || undefined)} />;
}

// ---------------------------------------------------------------------------------------------------------- ranking

function RankingControl({ question, value, onChange, disabled, describedBy, invalid }: ControlProps) {
    const base = (question.options ?? []).map((option) => option.value);
    const answered = Array.isArray(value) && value.length === base.length;
    const order = answered ? (value as string[]) : base;
    const move = (from: number, to: number) => {
        const next = [...order];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        onChange(next);
    };
    return (
        <div className="grid gap-2" aria-describedby={describedBy} aria-invalid={invalid || undefined}>
            <ol className="grid gap-1.5">
                {order.map((entry, index) => (
                    <li key={entry} className="flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-sm">
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums">{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate">{optionLabel(question, entry)}</span>
                        <Button type="button" size="icon-xs" variant="ghost" aria-label={`Move ${optionLabel(question, entry)} up`} disabled={disabled || index === 0} onClick={() => move(index, index - 1)}><ArrowUpIcon /></Button>
                        <Button type="button" size="icon-xs" variant="ghost" aria-label={`Move ${optionLabel(question, entry)} down`} disabled={disabled || index === order.length - 1} onClick={() => move(index, index + 1)}><ArrowDownIcon /></Button>
                    </li>
                ))}
            </ol>
            {answered ? null : (
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={disabled} onClick={() => onChange(order)}>Keep this order</Button>
            )}
        </div>
    );
}

// ------------------------------------------------------------------------------------------------- custom (widget)

function CustomControl({ question, value, onChange, disabled }: ControlProps) {
    return (
        <div className="grid gap-2">
            <HtmlFrame
                html={question.html ?? '<p>The agent did not provide a widget.</p>'}
                title={question.label}
                onAnswer={(answer) => {
                    if (!disabled) onChange(typeof answer === 'string' || Array.isArray(answer) ? answer : typeof answer === 'object' ? JSON.stringify(answer) : String(answer));
                }}
            />
            <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Your answer:</span>
                {value === undefined ? <span className="text-muted-foreground">none yet</span> : <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs">{Array.isArray(value) ? value.join(', ') : String(value)}</code>}
                {value !== undefined ? <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={() => onChange(undefined)}>Reset</Button> : null}
            </div>
        </div>
    );
}

const CONTROLS: Record<Question['type'], ((props: ControlProps) => ReactNode) | null> = {
    text: TextControl,
    textarea: TextControl,
    code: TextControl,
    single: SingleControl,
    multi: MultiControl,
    autocomplete: AutocompleteControl,
    boolean: BooleanControl,
    confirm: ConfirmControl,
    number: NumberControl,
    scale: ScaleControl,
    date: DateControl,
    ranking: RankingControl,
    custom: CustomControl,
    info: null,
};

/**
 * One question: its label, hint and required cue, the control for its type, an explanation beside it (agent-written HTML in a
 * sandbox) and its error. Two columns from `md` when there is an explanation.
 */
export function QuestionField({ question, value, onChange, error, disabled }: Omit<ControlProps, 'describedBy' | 'invalid'> & { error?: string }) {
    const labelId = useId();
    const errorId = useId();
    const Control = CONTROLS[question.type];
    const explanation = question.html && question.type !== 'custom' ? question.html : null;
    const required = question.required !== false && question.type !== 'info';
    return (
        <fieldset className="min-w-0 border-0 p-0" aria-labelledby={labelId}>
            <div className={cn('grid gap-4', explanation && 'md:grid-cols-2')}>
                <div className="grid content-start gap-2">
                    <legend id={labelId} className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                        {question.label}
                        {question.type !== 'info' ? <span className="text-xs font-normal text-muted-foreground">{required ? 'required' : 'optional'}</span> : null}
                    </legend>
                    {question.help ? <p className="text-xs text-muted-foreground">{question.help}</p> : null}
                    {Control ? <Control question={question} value={value} onChange={onChange} disabled={disabled} describedBy={error ? errorId : undefined} invalid={Boolean(error)} /> : null}
                    <p id={errorId} role={error ? 'alert' : undefined} className={cn('text-xs text-destructive', !error && 'sr-only')}>{error ?? ''}</p>
                </div>
                {explanation ? <HtmlFrame html={explanation} title={`Explanation: ${question.label}`} /> : null}
            </div>
        </fieldset>
    );
}
