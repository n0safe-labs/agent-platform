import { useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { PageHeader, Notice } from '@/components/app/kit';
import { DeliveryBoard } from '@/components/delivery/board';
import { BOARD_COLUMNS, type BoardColumn } from '@/components/delivery/board-model';
import { Changesets, DeliveryNotice, Previews, ReleaseReadiness, Rollbacks, SecurityFixes } from '@/components/delivery/sections';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

const TABS = ['board', 'readiness', 'previews', 'rollbacks', 'security', 'changesets'] as const;
type DeliveryTab = (typeof TABS)[number];

const TAB_LABEL: Record<DeliveryTab, string> = {
    board: 'What ships next',
    readiness: 'Release readiness',
    previews: 'Previews',
    rollbacks: 'Rollback rehearsals',
    security: 'Security fixes',
    changesets: 'Changesets',
};

const pick = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined => allowed.find((item) => item === value);

export const Route = createFileRoute('/delivery')({
    head: () => ({ meta: [{ title: 'Delivery · Agent Platform' }] }),
    // The selected tab and column live in the address, so a link can point at one column of the board.
    validateSearch: (search: Record<string, unknown>): { tab?: DeliveryTab; column?: BoardColumn } => {
        const tab = pick(search.tab, TABS);
        const column = pick(search.column, BOARD_COLUMNS);
        return { ...(tab ? { tab } : {}), ...(column ? { column } : {}) };
    },
    component: DeliveryPage,
});

function DeliveryPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const search = Route.useSearch();
    const ready = mounted && isMember;
    const tab: DeliveryTab = search.tab ?? 'board';
    const column = search.column;

    return (
        <div className="space-y-6">
            <PageHeader
                title="Delivery"
                description="One board for what ships next, then the detail for each gate. Every action becomes an ordinary agent job or a record of what was observed."
                actions={
                    <Button variant="outline" asChild>
                        <Link to="/releases-center">Releases center</Link>
                    </Button>
                }
            />
            {ready ? (
                <>
                    <DeliveryNotice />
                    <nav aria-label="Delivery sections" className="border-b">
                        <ul className="flex flex-wrap items-end gap-1">
                            {TABS.map((id) => (
                                <li key={id}>
                                    <Link
                                        to="/delivery"
                                        search={{ tab: id }}
                                        aria-current={tab === id ? 'page' : undefined}
                                        className={cn(
                                            '-mb-px inline-flex whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors',
                                            tab === id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                                        )}
                                    >
                                        {TAB_LABEL[id]}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </nav>
                    {tab === 'board' ? <DeliveryBoard ready={ready} column={column} /> : null}
                    {tab === 'readiness' ? <ReleaseReadiness /> : null}
                    {tab === 'previews' ? <Previews /> : null}
                    {tab === 'rollbacks' ? <Rollbacks /> : null}
                    {tab === 'security' ? <SecurityFixes /> : null}
                    {tab === 'changesets' ? <Changesets /> : null}
                </>
            ) : (
                <Notice tone="info" title="Sign in to see delivery work">Members can read reports and start jobs; viewers stay read-only.</Notice>
            )}
        </div>
    );
}
