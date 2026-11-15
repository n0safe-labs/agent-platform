/**
 * The action center: repository access, capability requests, people asking to sign in and environment requests
 * in one prioritized queue, with inline decisions, bulk actions, filters and an explain panel.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { InboxIcon, KeyboardIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { ConfirmDialog, EmptyState, ListSkeleton, LoadingButton, Notice, Stat, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { DecisionBadge, RiskBadge, TypeIcon } from './badges';
import { DecisionControls } from './decision-controls';
import type { EnvironmentOption } from './decision-controls';
import { FilterBar } from './filter-bar';
import { QUEUE_TYPE_LABEL, bulkGuard, buildQueue, filterQueue, projectLabel, sortQueue } from './queue';
import type { QueueFilters, QueueItem, QueueType } from './queue';
import { RequestSheet } from './request-sheet';
import { useQueueActions } from './use-queue-actions';
import type { Decision } from './use-queue-actions';

export function ActionCenter({ defaultType = 'all' }: { defaultType?: QueueType | 'all' }) {
    const { isAdmin, isMember, status } = useAuth();
    const [filters, setFilters] = useState<QueueFilters>({ type: defaultType, project: 'all', risk: 'all', status: 'pending', age: 'any' });
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [activeKey, setActiveKey] = useState<string | null>(null);
    const [detailKey, setDetailKey] = useState<string | null>(null);
    const rowRefs = useRef(new Map<string, HTMLLIElement>());

    const repositories = useQuery({
        ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'all' } }),
        enabled: isMember && isAdmin,
        refetchInterval: 15_000,
    });
    const capabilities = useQuery({
        ...orpc.capabilities.overview.queryOptions({ input: {} }),
        enabled: isMember,
        refetchInterval: 15_000,
    });
    const people = useQuery({
        ...orpc.auth.requestsList.queryOptions({ input: {} }),
        enabled: isMember && isAdmin,
        refetchInterval: 30_000,
    });
    const environments = useQuery({
        ...orpc.environments.overview.queryOptions({ input: {} }),
        enabled: isMember,
        refetchInterval: 20_000,
    });

    const items = useMemo(
        () =>
            buildQueue({
                repositories: repositories.data?.requests,
                capabilities: capabilities.data?.requests,
                people: people.data?.requests,
                environments: environments.data?.requests,
                grants: capabilities.data?.grants,
                catalog: capabilities.data?.catalog,
            }),
        [repositories.data, capabilities.data, people.data, environments.data],
    );

    const environmentOptions: EnvironmentOption[] = useMemo(
        () => (environments.data?.environments ?? []).map((environment) => ({ id: environment.id, name: environment.name, scope: environment.scope, status: environment.status })),
        [environments.data],
    );

    const filtered = useMemo(() => sortQueue(filterQueue(items, filters)), [items, filters]);
    const projects = useMemo(() => [...new Set(items.map((item) => item.project).filter((scope): scope is string => Boolean(scope)))].sort(), [items]);

    const pending = items.filter((item) => item.pending);
    const risky = pending.filter((item) => item.risk.level === 'high' || item.risk.level === 'critical');
    const oldest = pending.reduce<string | null>((oldestAt, item) => (!oldestAt || Date.parse(item.createdAt) < Date.parse(oldestAt) ? item.createdAt : oldestAt), null);

    const { run, busy, anyBusy } = useQueueActions(status?.user?.login ?? 'you');

    const selectedItems = useMemo(() => items.filter((item) => selected.has(item.key)), [items, selected]);
    const selectionType = selectedItems[0]?.type ?? null;
    const guard = bulkGuard(selectedItems);
    const canDenyBulk = selectedItems.length > 0 && selectedItems.every((item) => item.pending && item.type === selectedItems[0]?.type);
    const detail = detailKey ? (items.find((item) => item.key === detailKey) ?? null) : null;

    const toggle = (key: string) => {
        setSelected((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const decideOne = async (item: QueueItem, decision: Decision) => {
        const ok = await run([item], decision);
        if (ok) {
            setSelected((current) => {
                if (!current.has(item.key)) return current;
                const next = new Set(current);
                next.delete(item.key);
                return next;
            });
            if (detailKey === item.key) setDetailKey(null);
        }
        return ok;
    };

    const decideBulk = async (approve: boolean) => {
        const ok = await run(selectedItems, { approve, duration: 'job' });
        if (ok) setSelected(new Set());
    };

    const isTyping = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        return Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
    };

    /** Shortcuts only act while focus is in the queue (or nowhere), never on a sidebar link or a page control. */
    const inQueue = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        return target === document.body || Boolean(target?.closest('[data-approval-queue]'));
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (detail || event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || isTyping(event) || !inQueue(event)) return;
            if (!filtered.length) return;
            const current = filtered.findIndex((item) => item.key === activeKey);
            const at = current < 0 ? 0 : current;
            const focusAt = (index: number) => {
                const target = filtered[Math.max(0, Math.min(index, filtered.length - 1))];
                if (!target) return;
                setActiveKey(target.key);
                rowRefs.current.get(target.key)?.focus();
            };
            if (event.key === 'j' || event.key === 'ArrowDown') {
                event.preventDefault();
                focusAt(current < 0 ? 0 : at + 1);
                return;
            }
            if (event.key === 'k' || event.key === 'ArrowUp') {
                event.preventDefault();
                focusAt(current < 0 ? 0 : at - 1);
                return;
            }
            const item = filtered[at];
            if (!item) return;
            if (event.key === 'Enter' || event.key === 'o') {
                event.preventDefault();
                setDetailKey(item.key);
                return;
            }
            if (!isAdmin || !item.pending || anyBusy) return;
            if (event.key === 'x') {
                event.preventDefault();
                toggle(item.key);
                return;
            }
            if ((event.key === 'a' || event.key === 'd') && !item.blocked) {
                event.preventDefault();
                void decideOne(item, { approve: event.key === 'a' });
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    const failures = [
        ['repository access', repositories.error],
        ['agent requests', capabilities.error],
        ['people', people.error],
        ['environments', environments.error],
    ].filter((entry): entry is [string, Error] => Boolean(entry[1]));
    const loading = repositories.isLoading || capabilities.isLoading || people.isLoading || environments.isLoading;

    return (
        <div className="grid gap-4">
            <div className="grid gap-3 sm:grid-cols-3">
                <Stat label="Waiting" value={pending.length} tone={pending.length ? 'warn' : 'plain'} />
                <Stat label="High or critical risk" value={risky.length} tone={risky.length ? 'err' : 'plain'} />
                <Stat label="Oldest waiting" value={oldest ? relativeTime(oldest) : '—'} />
            </div>

            <FilterBar filters={filters} onChange={setFilters} projects={projects} shown={filtered.length} total={items.length} />

            {!isAdmin ? <Notice tone="info">Only administrators can decide. You can see what is waiting and open any request to read it.</Notice> : null}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                    <KeyboardIcon className="size-3.5" />
                    <kbd className="rounded border px-1">j</kbd>/<kbd className="rounded border px-1">k</kbd> move · <kbd className="rounded border px-1">a</kbd> approve · <kbd className="rounded border px-1">d</kbd> deny · <kbd className="rounded border px-1">x</kbd> select · <kbd className="rounded border px-1">Enter</kbd> explain
                </span>
            </div>

            {failures.length ? (
                <Notice tone="err" title="Some requests could not be loaded">
                    <ul className="list-disc space-y-0.5 pl-5">
                        {failures.map(([label, error]) => <li key={label}>{label}: {error.message}</li>)}
                    </ul>
                </Notice>
            ) : null}

            {selectedItems.length ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                    <span className="text-sm font-medium">
                        {selectedItems.length} selected{selectionType ? ` · ${QUEUE_TYPE_LABEL[selectionType]}` : ''}
                    </span>
                    {guard.blocked ? <span className="text-xs text-destructive">{guard.blocked}</span> : null}
                    <div className="ml-auto flex flex-wrap gap-2">
                        {guard.allowed ? (
                            guard.needsConfirmation ? (
                                <ConfirmDialog
                                    destructive
                                    title={`Approve ${selectedItems.length} request${selectedItems.length === 1 ? '' : 's'}?`}
                                    description={
                                        <span className="grid gap-1">
                                            This includes production, destructive or people access. Approve only after reading each one.
                                            {selectedItems.map((item) => <span key={item.key} className="text-xs">{item.title} — {item.risk.reasons.join(' · ') || 'no risk signals'}</span>)}
                                        </span>
                                    }
                                    confirmLabel="Approve anyway"
                                    onConfirm={() => void decideBulk(true)}
                                >
                                    <Button size="sm" disabled={anyBusy}><ShieldAlertIcon /> Approve selected</Button>
                                </ConfirmDialog>
                            ) : (
                                <LoadingButton size="sm" loading={anyBusy} disabled={anyBusy} onClick={() => void decideBulk(true)}><ShieldCheckIcon /> Approve selected</LoadingButton>
                            )
                        ) : null}
                        {canDenyBulk ? (
                            <ConfirmDialog
                                destructive
                                title={`Deny ${selectedItems.length} request${selectedItems.length === 1 ? '' : 's'}?`}
                                description="The agents are told they were refused and carry on without them."
                                confirmLabel="Deny selected"
                                onConfirm={() => void decideBulk(false)}
                            >
                                <Button variant="outline" size="sm" disabled={anyBusy} className="text-destructive hover:text-destructive"><XIcon /> Deny selected</Button>
                            </ConfirmDialog>
                        ) : null}
                        <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
                    </div>
                </div>
            ) : null}

            {loading ? (
                <ListSkeleton rows={4} />
            ) : !filtered.length ? (
                items.length ? (
                    <EmptyState icon={<InboxIcon />} title="Nothing matches these filters" action={<Button variant="outline" size="sm" onClick={() => setFilters({ type: 'all', project: 'all', risk: 'all', status: 'pending', age: 'any' })}>Show everything pending</Button>}>
                        Clear the filters, or switch to decided requests to see history.
                    </EmptyState>
                ) : (
                    <EmptyState icon={<InboxIcon />} title="Nothing waiting for a decision">Repository access, capability and environment requests, and people asking to sign in all appear here.</EmptyState>
                )
            ) : (
                <ul data-approval-queue className="overflow-hidden rounded-lg border">
                    {filtered.map((item) => {
                        const active = activeKey === item.key;
                        const checked = selected.has(item.key);
                        const lockOtherType = Boolean(selectionType && selectionType !== item.type);
                        const itemBusy = busy.includes(item.key);
                        return (
                            <li
                                key={item.key}
                                ref={(node) => {
                                    if (node) rowRefs.current.set(item.key, node);
                                    else rowRefs.current.delete(item.key);
                                }}
                                tabIndex={0}
                                onFocus={() => setActiveKey(item.key)}
                                data-active={active || undefined}
                                className={cn('grid gap-3 border-b p-3 last:border-b-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', active && 'bg-muted/40', !item.pending && 'opacity-75')}
                            >
                                <div className="flex items-start gap-3">
                                    {isAdmin && item.pending ? (
                                        <Checkbox
                                            className="mt-1.5"
                                            checked={checked}
                                            disabled={anyBusy || lockOtherType}
                                            onCheckedChange={() => toggle(item.key)}
                                            aria-label={`Select ${item.title}`}
                                            title={lockOtherType ? 'Bulk actions need requests of one type' : undefined}
                                        />
                                    ) : (
                                        <span className="w-4" aria-hidden="true" />
                                    )}
                                    <TypeIcon type={item.type} />
                                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDetailKey(item.key)}>
                                        <span className="flex flex-wrap items-center gap-2">
                                            <span className="font-medium break-words">{item.title}</span>
                                            <RiskBadge risk={item.risk} />
                                            {item.pending ? null : <DecisionBadge status={item.status} />}
                                            {item.blocked ? <StatusBadge tone="err">Blocked</StatusBadge> : null}
                                        </span>
                                        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                                            <span>{QUEUE_TYPE_LABEL[item.type]}</span>
                                            <span>{projectLabel(item.project)}</span>
                                            <span>{item.jobTitle ? `Agent · ${item.jobTitle}` : item.requester}</span>
                                            <span title={item.createdAt}>{relativeTime(item.createdAt)}</span>
                                            {item.requested ? <span>{item.requested}</span> : null}
                                            {item.expiresAt ? <span title={item.expiresAt}>expires {relativeTime(item.expiresAt)}</span> : null}
                                            {!item.pending && item.decidedBy ? <span>by {item.decidedBy}</span> : null}
                                        </span>
                                        {item.reason.trim() ? <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground">{item.reason}</span> : null}
                                    </button>
                                    <div className="flex shrink-0 flex-col items-end gap-1">
                                        <Button variant="ghost" size="sm" onClick={() => setDetailKey(item.key)}>Explain</Button>
                                        {item.pending ? null : <a href={item.auditHref} className="text-xs underline underline-offset-4">Audit</a>}
                                    </div>
                                </div>
                                <DecisionControls item={item} canDecide={isAdmin} busy={itemBusy} anyBusy={anyBusy} environments={environmentOptions} onDecide={(decision) => void decideOne(item, decision)} />
                            </li>
                        );
                    })}
                </ul>
            )}

            <RequestSheet
                item={detail}
                onClose={() => setDetailKey(null)}
                canDecide={isAdmin}
                busy={detail ? busy.includes(detail.key) : false}
                anyBusy={anyBusy}
                environments={environmentOptions}
                onDecide={(decision) => { if (detail) void decideOne(detail, decision); }}
            />
        </div>
    );
}
