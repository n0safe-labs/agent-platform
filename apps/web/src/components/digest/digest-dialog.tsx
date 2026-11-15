import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import type { DigestPeriod } from '@/lib/digest';
import { DigestPanel } from './digest-panel';

/** The digest in a dialog, so it can be opened from the command palette without its own page. */
export function DigestDialog({ open, onOpenChange, initialPeriod = 'day' }: { open: boolean; onOpenChange: (open: boolean) => void; initialPeriod?: DigestPeriod }) {
    const [period, setPeriod] = useState<DigestPeriod>(initialPeriod);
    useEffect(() => {
        if (open) setPeriod(initialPeriod);
    }, [open, initialPeriod]);
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{period === 'day' ? 'Daily' : 'Weekly'} digest</DialogTitle>
                    <DialogDescription>
                        What happened across jobs, projects, failures, spend and pending decisions. Generated when you open it; no notification is sent.
                    </DialogDescription>
                </DialogHeader>
                <DigestPanel period={period} onPeriodChange={setPeriod} />
            </DialogContent>
        </Dialog>
    );
}
