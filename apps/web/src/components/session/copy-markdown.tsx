import { useState } from 'react';
import { CheckIcon, ClipboardCopyIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';

/** Copies the session as Markdown. The text is built when asked for, not on every render. */
export function CopyMarkdown({ getText }: { getText: () => string }) {
    const [done, setDone] = useState(false);
    return (
        <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Copy the session as Markdown"
            title="Copy the session as Markdown"
            onClick={() => {
                navigator.clipboard?.writeText(getText()).then(
                    () => {
                        setDone(true);
                        setTimeout(() => setDone(false), 1500);
                    },
                    () => toast.error('Could not copy'),
                );
            }}
        >
            {done ? <CheckIcon /> : <ClipboardCopyIcon />}
        </Button>
    );
}
