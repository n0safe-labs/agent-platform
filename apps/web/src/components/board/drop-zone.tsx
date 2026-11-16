import { useState, type DragEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A drop target that only reacts while a card is being dragged and the target accepts it. */
export function BoardDropZone({ label, hint, armed, onDrop, className, children }: {
    label: string;
    hint?: string;
    /** A drag is in progress and this zone can take the card. */
    armed: boolean;
    onDrop: (event: DragEvent<HTMLDivElement>) => void;
    className?: string;
    children?: ReactNode;
}) {
    const [over, setOver] = useState(false);
    return (
        <div
            aria-label={label}
            onDragOver={(event) => {
                if (!armed) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
                event.preventDefault();
                setOver(false);
                onDrop(event);
            }}
            className={cn('rounded-lg border border-dashed transition-colors', over ? 'border-primary bg-primary/10' : 'border-border', className)}
        >
            <p className={cn('px-2 pt-1.5 text-xs font-medium', armed ? 'text-foreground' : 'text-muted-foreground')}>{label}</p>
            {hint ? <p className="px-2 pb-1.5 text-xs text-muted-foreground">{hint}</p> : null}
            {children}
        </div>
    );
}
