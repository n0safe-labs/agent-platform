import { clockTime } from '@/lib/assistant';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';

export function Time({ iso, className }: { iso: string; className?: string }) {
    if (!iso) return null;
    return <time dateTime={iso} title={clockTime(iso)} className={cn('text-[11px] text-muted-foreground tabular-nums', className)}>{relativeTime(iso)}</time>;
}
