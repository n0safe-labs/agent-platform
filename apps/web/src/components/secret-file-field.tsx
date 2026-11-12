import { useRef, useState, type DragEvent } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { StatusBadge, toast } from '@/components/app/kit';
import { cn } from '@/lib/utils';

/** A key is a couple of kilobytes; anything bigger is not what was meant. */
const MAX_BYTES = 20_000;

/**
 * A secret that lives in a file (a private key): choose it, or drop it on the box, and its text is read in the
 * browser and handed over as the field's value. The key is never displayed back; pasting stays available as a fallback.
 */
export function SecretFileField({ label, help, required, value, onChange, disabled, accept = '.pem,.key,.txt,text/plain' }: {
    label: ReactNode;
    help?: ReactNode;
    required?: boolean;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    accept?: string;
}) {
    const input = useRef<HTMLInputElement>(null);
    const [fileName, setFileName] = useState<string | null>(null);
    const [pasting, setPasting] = useState(false);
    const [over, setOver] = useState(false);

    const load = async (file: File | undefined) => {
        if (!file) return;
        if (file.size > MAX_BYTES) {
            toast.error('That file is too big to be a key');
            return;
        }
        onChange(await file.text());
        setFileName(file.name);
        setPasting(false);
    };
    const clear = () => {
        onChange('');
        setFileName(null);
        if (input.current) input.current.value = '';
    };
    const drop = (event: DragEvent) => {
        event.preventDefault();
        setOver(false);
        if (!disabled) void load(event.dataTransfer.files[0]);
    };

    return (
        <div className="grid gap-1.5">
            <Label>{label}{required ? ' *' : ''}</Label>
            <div
                className={cn('flex flex-wrap items-center gap-2 rounded-md border border-dashed p-3', over && 'border-primary bg-accent')}
                onDragOver={(event) => { event.preventDefault(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={drop}
            >
                <input ref={input} type="file" accept={accept} hidden onChange={(event) => void load(event.target.files?.[0])} />
                <Button type="button" variant="outline" disabled={disabled} onClick={() => input.current?.click()}>{value ? 'Choose another file' : 'Choose the file'}</Button>
                {value ? <StatusBadge tone="ok">{fileName ?? 'Pasted key'} (kept hidden)</StatusBadge> : <span className="text-sm text-muted-foreground">or drop it here</span>}
                {value ? <Button type="button" size="sm" variant="ghost" onClick={clear} disabled={disabled}>Remove</Button> : null}
                <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setPasting((open) => !open)} disabled={disabled}>{pasting ? 'Hide' : 'Paste instead'}</Button>
            </div>
            {pasting ? (
                <Textarea
                    rows={6}
                    value={value}
                    disabled={disabled}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="-----BEGIN RSA PRIVATE KEY-----"
                    className="font-mono text-xs"
                    onChange={(event) => { onChange(event.target.value); setFileName(null); }}
                />
            ) : null}
            {help ? <p className="text-xs text-muted-foreground">{help}</p> : null}
        </div>
    );
}
