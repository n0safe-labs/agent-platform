import { useState } from 'react';
import { CheckIcon, CopyIcon, LinkIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
    const [done, setDone] = useState(false);
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            title={label}
            onClick={() => {
                navigator.clipboard?.writeText(text).then(
                    () => {
                        setDone(true);
                        setTimeout(() => setDone(false), 1500);
                    },
                    () => toast.error('Could not copy'),
                );
            }}
        >
            {done ? <CheckIcon /> : <CopyIcon />}
        </Button>
    );
}

/** Copies a permalink to a message or a page; the icon confirms for a moment. */
export function CopyLinkButton({ url, label = 'Copy link' }: { url: string; label?: string }) {
    const [done, setDone] = useState(false);
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            title={label}
            disabled={!url}
            onClick={() => {
                navigator.clipboard?.writeText(url).then(
                    () => {
                        setDone(true);
                        setTimeout(() => setDone(false), 1500);
                    },
                    () => toast.error('Could not copy the link'),
                );
            }}
        >
            {done ? <CheckIcon /> : <LinkIcon />}
        </Button>
    );
}
