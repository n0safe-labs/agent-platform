import { useId, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { CheckIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@n0safe-labs/ui/components/shadcn/alert-dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@n0safe-labs/ui/components/shadcn/avatar';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { ScrollArea } from '@n0safe-labs/ui/components/shadcn/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@n0safe-labs/ui/components/shadcn/select';
import { Switch } from '@n0safe-labs/ui/components/shadcn/switch';
import { cn } from '@/lib/utils';

export { toast } from 'sonner';

/** Meaning of a colour, shared by badges, alerts and stats. `plain` is neutral. */
export type Tone = 'ok' | 'err' | 'warn' | 'info' | 'plain';

const TONE_BADGE: Record<Tone, string> = {
    ok: 'border-transparent bg-success/15 text-success',
    err: 'border-transparent bg-destructive/15 text-destructive',
    warn: 'border-transparent bg-warning/15 text-warning',
    info: 'border-transparent bg-info/15 text-info',
    plain: 'border-transparent bg-muted text-muted-foreground',
};

/** A short status label (job state, health, role). `pulse` marks something happening right now. */
export function StatusBadge({ tone = 'plain', pulse, className, children }: { tone?: Tone; pulse?: boolean; className?: string; children: ReactNode }) {
    return (
        <Badge variant="outline" className={cn('gap-1.5 font-medium', TONE_BADGE[tone], className)}>
            <span className={cn('size-1.5 rounded-full bg-current', pulse && 'animate-pulse')} aria-hidden="true" />
            {children}
        </Badge>
    );
}

export function Spinner({ className }: { className?: string }) {
    return <Loader2Icon className={cn('size-4 animate-spin', className)} aria-label="Loading" />;
}

/** A button that shows progress and cannot be double-clicked while its action runs. */
export function LoadingButton({ loading, disabled, children, ...props }: ComponentProps<typeof Button> & { loading?: boolean }) {
    return (
        <Button {...props} disabled={disabled || loading}>
            {loading ? <Spinner /> : null}
            {children}
        </Button>
    );
}

export function PageHeader({ title, description, actions, back }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
    return (
        <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
                {back}
                <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                {description ? <p className="max-w-3xl text-sm text-muted-foreground">{description}</p> : null}
            </div>
            {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
    );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
            {icon ? <div className="text-muted-foreground [&_svg]:size-8">{icon}</div> : null}
            <p className="font-medium">{title}</p>
            {children ? <p className="max-w-md text-sm text-muted-foreground">{children}</p> : null}
            {action ? <div className="mt-2">{action}</div> : null}
        </div>
    );
}

/** An inline message: `warn` and `err` for things to fix, `info` for context, `ok` for confirmations. */
export function Notice({ tone = 'info', title, children, className }: { tone?: Tone; title?: ReactNode; children?: ReactNode; className?: string }) {
    const color: Record<Tone, string> = {
        ok: 'border-success/40 text-success *:data-[slot=alert-description]:text-success/90',
        err: 'border-destructive/40 text-destructive',
        warn: 'border-warning/40 text-warning *:data-[slot=alert-description]:text-warning/90',
        info: '',
        plain: '',
    };
    return (
        <Alert variant={tone === 'err' ? 'destructive' : 'default'} className={cn(color[tone], className)}>
            {title ? <AlertTitle>{title}</AlertTitle> : null}
            {children ? <AlertDescription>{children}</AlertDescription> : null}
        </Alert>
    );
}

/** A labelled control with optional help text underneath. */
export function Field({ label, hint, error, htmlFor, className, children }: { label?: ReactNode; hint?: ReactNode; /** Why the value is not accepted; shown under the control in the error colour. */ error?: ReactNode; htmlFor?: string; className?: string; children: ReactNode }) {
    return (
        <div className={cn('grid gap-1.5', className)}>
            {label ? <Label htmlFor={htmlFor}>{label}</Label> : null}
            {children}
            {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
    );
}

/** Text input with its label and hint wired together. */
export function TextField({ label, hint, className, ...props }: Omit<ComponentProps<typeof Input>, 'onChange'> & { label?: ReactNode; hint?: ReactNode; onChange?: (value: string) => void }) {
    const id = useId();
    const { onChange, ...rest } = props;
    return (
        <Field label={label} hint={hint} htmlFor={id} className={className}>
            <Input id={id} {...rest} onChange={(event) => onChange?.(event.target.value)} />
        </Field>
    );
}

/** A switch with its label and explanation. Use `title` for an icon-only switch in a table cell. */
export function SwitchField({ checked, onChange, label, hint, disabled, title }: { checked: boolean; onChange: (value: boolean) => void; label?: ReactNode; hint?: ReactNode; disabled?: boolean; title?: string }) {
    const id = useId();
    return (
        <div className="flex items-start gap-3">
            <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={title} className="mt-0.5" />
            {label || hint ? (
                <div className="grid gap-0.5">
                    {label ? (
                        <Label htmlFor={id} className="leading-snug">
                            {label}
                        </Label>
                    ) : null}
                    {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
                </div>
            ) : null}
        </div>
    );
}

export interface Option<T extends string | number = string> {
    value: T;
    label: ReactNode;
    disabled?: boolean;
}

/** Radix selects cannot hold an empty value, so "nothing chosen" travels as this sentinel. */
const NONE = '__none__';

/**
 * A dropdown. `value` may be '' (nothing chosen); `clearLabel` adds an option that sets it back to ''.
 * Values may be numbers: they are converted back on change.
 */
export function SelectField<T extends string | number>({ label, hint, value, options, onChange, placeholder = 'Choose…', clearLabel, disabled, className, small }: {
    label?: ReactNode;
    hint?: ReactNode;
    value: T | '';
    options: Option<T>[];
    onChange: (value: T | '') => void;
    placeholder?: string;
    clearLabel?: string;
    disabled?: boolean;
    className?: string;
    small?: boolean;
}) {
    const id = useId();
    return (
        <Field label={label} hint={hint} htmlFor={id} className={className}>
            <Select
                value={value === '' ? (clearLabel ? NONE : '') : String(value)}
                disabled={disabled}
                onValueChange={(next) => {
                    if (next === NONE) return onChange('');
                    const picked = options.find((option) => String(option.value) === next);
                    if (picked) onChange(picked.value);
                }}
            >
                <SelectTrigger id={id} size={small ? 'sm' : 'default'} className="w-full">
                    <SelectValue placeholder={placeholder} />
                </SelectTrigger>
                <SelectContent>
                    {clearLabel ? <SelectItem value={NONE}>{clearLabel}</SelectItem> : null}
                    {options.map((option) => (
                        <SelectItem key={String(option.value)} value={String(option.value)} disabled={option.disabled}>
                            {option.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </Field>
    );
}

/** Pick any number of values from a list (labels, roles, repositories). Scrolls when long. */
export function CheckboxGroup<T extends string>({ options, value, onChange, empty = 'Nothing to choose from.', maxHeight = 200 }: { options: Array<{ value: T; label: ReactNode }>; value: T[]; onChange: (value: T[]) => void; empty?: string; maxHeight?: number }) {
    if (!options.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
    const toggle = (item: T, on: boolean) => onChange(on ? [...value, item] : value.filter((entry) => entry !== item));
    return (
        <ScrollArea className="rounded-md border" style={{ maxHeight }}>
            <div className="grid gap-2 p-3" style={{ maxHeight }}>
                {options.map((option) => (
                    <Label key={option.value} className="flex items-center gap-2 font-normal">
                        <Checkbox checked={value.includes(option.value)} onCheckedChange={(on) => toggle(option.value, on === true)} />
                        {option.label}
                    </Label>
                ))}
            </div>
        </ScrollArea>
    );
}

/** A read-only value with a copy button (webhook URLs, tokens shown once). */
export function CopyField({ value, className }: { value: string; className?: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard blocked: the value stays selectable in the field.
        }
    };
    return (
        <div className={cn('flex items-center gap-2', className)}>
            <Input readOnly value={value} className="font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
            <Button type="button" variant="outline" size="icon" onClick={copy} aria-label="Copy">
                {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
        </div>
    );
}

export function KeyValue({ items }: { items: Array<[string, ReactNode]> }) {
    return (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            {items.map(([key, value]) => (
                <div key={key} className="contents">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="min-w-0 break-words">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

export function Stat({ label, value, tone = 'plain' }: { label: string; value: ReactNode; tone?: Tone }) {
    const color: Record<Tone, string> = { ok: 'text-success', err: 'text-destructive', warn: 'text-warning', info: 'text-info', plain: '' };
    return (
        <div className="rounded-lg border bg-card p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
            <p className={cn('mt-1 text-2xl font-semibold tabular-nums', color[tone])}>{value}</p>
        </div>
    );
}

/** A person or bot. A missing or broken picture falls back to the first letter. */
export function UserAvatar({ src, name, className }: { src?: string | null; name: string; className?: string }) {
    return (
        <Avatar className={className}>
            {src ? <AvatarImage src={src} alt="" /> : null}
            <AvatarFallback>{(name.trim()[0] ?? '?').toUpperCase()}</AvatarFallback>
        </Avatar>
    );
}

/** Asks before doing something that cannot be undone. `children` is the button that opens the question. */
export function ConfirmDialog({ title, description, confirmLabel = 'Confirm', destructive, onConfirm, children }: { title: string; description?: ReactNode; confirmLabel?: string; destructive?: boolean; onConfirm: () => void; children: ReactNode }) {
    return (
        <AlertDialog>
            <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction variant={destructive ? 'destructive' : 'default'} onClick={onConfirm}>
                        {confirmLabel}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

/** Table cell text that must not blow the layout up (long repository paths, URLs). */
export const clip = 'max-w-[28ch] truncate';

/** Page skeleton rows while a list loads. */
export function ListSkeleton({ rows = 4 }: { rows?: number }) {
    return (
        <div className="grid gap-2" aria-busy="true">
            {Array.from({ length: rows }, (_, index) => (
                <div key={index} className="h-12 animate-pulse rounded-md bg-muted" />
            ))}
        </div>
    );
}
