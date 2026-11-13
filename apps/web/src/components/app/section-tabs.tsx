import { Link } from '@tanstack/react-router';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import type { ResolvedTabs } from '@/lib/nav';
import { cn } from '@/lib/utils';

/**
 * The tab bar shared by pages that belong together (Inbox, Integrations, Project rules). Every tab is a real route, so
 * links, bookmarks and the back button keep working; the layout renders it above whichever of the pages is open.
 */
export function SectionTabs({ resolved, counts = {} }: { resolved: ResolvedTabs; counts?: Partial<Record<'approvals' | 'requests' | 'people', number | undefined>> }) {
    return (
        <nav aria-label={resolved.title} className="mb-6 -mx-4 overflow-x-auto border-b px-4 md:mx-0 md:px-0">
            <ul className="flex min-w-max items-end gap-1">
                {resolved.tabs.map((tab) => {
                    const active = tab.id === resolved.activeId;
                    const count = tab.badge ? counts[tab.badge] : undefined;
                    return (
                        <li key={tab.id}>
                            <Link
                                // The tab's search is a plain string map; the route validates it.
                                to={tab.to as never}
                                search={(tab.search ?? {}) as never}
                                title={tab.description}
                                aria-current={active ? 'page' : undefined}
                                className={cn(
                                    '-mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors',
                                    active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                                )}
                            >
                                {tab.label}
                                {count ? <Badge variant="secondary" className="h-5 min-w-5 justify-center px-1.5 text-xs">{count}</Badge> : null}
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}
