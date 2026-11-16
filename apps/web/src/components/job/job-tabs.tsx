import { JOB_TAB_META, type JobTab } from '@/lib/job-tabs';
import { cn } from '@/lib/utils';

/** The job's five lenses. Sticky so a long tab never loses its switcher; the count badge says what is inside. */
export function JobTabBar({ tab, onTab, counts }: { tab: JobTab; onTab: (tab: JobTab) => void; counts: Partial<Record<JobTab, number | ''>> }) {
    return (
        <nav aria-label="Job sections" className="sticky top-0 z-20 -mx-1 flex gap-1 overflow-x-auto border-b bg-background/95 px-1 pt-1 backdrop-blur scrollbar-none">
            {JOB_TAB_META.map((entry) => {
                const current = entry.id === tab;
                const count = counts[entry.id];
                return (
                    <button
                        key={entry.id}
                        type="button"
                        aria-current={current ? 'page' : undefined}
                        title={`${entry.label} (${entry.shortcut})`}
                        onClick={() => onTab(entry.id)}
                        className={cn(
                            'relative flex shrink-0 items-center gap-1.5 rounded-t-md border-b-2 px-3 py-2 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                            current ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                        )}
                    >
                        {entry.label}
                        {count ? <span className={cn('min-w-4 rounded-full px-1 text-center text-[10px] tabular-nums', current ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground')}>{count}</span> : null}
                        <kbd className="hidden rounded border px-1 text-[9px] font-normal text-muted-foreground md:inline">{entry.shortcut}</kbd>
                    </button>
                );
            })}
        </nav>
    );
}
