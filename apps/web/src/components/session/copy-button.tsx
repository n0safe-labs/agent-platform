import { useState } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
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
