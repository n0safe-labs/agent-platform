import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRightIcon, BellIcon, BookOpenIcon, BrainCircuitIcon, CheckCircle2Icon, GitBranchIcon, PuzzleIcon, SearchIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Notice, PageHeader, SelectField, Stat } from '@/components/app/kit';
import { PageError, PageLoading } from '@/components/app/states';
import { usePlatformSwitch } from './platform-grid';
import { ConnectionHealthTable, ProviderHealthTable } from './connection-health-table';
import { InstallCard } from './install-card';
import { IntegrationCard } from './integration-card';
import { IntegrationSheet } from './integration-sheet';
import type { CheckResult } from './plugin-card';
import { CATEGORY_LABEL, CATEGORY_PURPOSE, FILTER_THRESHOLD, categoryOf, countStatuses, filterEntries, nextStep, statusOf, type Category, type Entry, type NextStep, type StatusFilter } from '@/lib/integrations';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Platform, Plugin } from './plugin-card';

const CATEGORY_ORDER: Category[] = ['connections', 'ai', 'notifications', 'knowledge', 'extensions'];
const CATEGORY_ICON: Record<Category, ReactNode> = {
    connections: <GitBranchIcon />,
    ai: <BrainCircuitIcon />,
    notifications: <BellIcon />,
    knowledge: <BookOpenIcon />,
    extensions: <PuzzleIcon />,
};

/** What to do when a category has nothing in it: say why it matters and give the way in. */
function emptyGuide(category: Category): { title: string; text: string; action?: ReactNode } {
    switch (category) {
        case 'connections':
            return { title: 'Nothing connected yet', text: 'No connection plugin is installed, so nobody can ask the bot for work. Add a GitHub, GitLab or Jira plugin below; installing it is the first step, connecting its bot comes next.' };
        case 'ai':
            return { title: 'Add an AI provider', text: 'Agents need a model to run. Install a provider plugin below, then give it its address or key and test it.' };
        case 'notifications':
            return { title: 'Nothing is sent outside the issue thread yet', text: 'Optional. Install a notifier plugin to post updates to a chat channel or your own tools.' };
        case 'knowledge':
            return {
                title: 'No knowledge connector installed',
                text: 'Hand-written pages and websites work without one. Install a connector only to let agents search a wiki or archive.',
                action: <Button asChild size="sm" variant="outline"><Link to="/knowledge">Add a knowledge source</Link></Button>,
            };
        case 'extensions':
            return { title: 'No extension installed', text: 'Extensions add tools, dashboard pages and listeners. Install one below; each permission is granted separately.', action: <Button asChild size="sm" variant="outline"><Link to="/extensions">Open extension permissions</Link></Button> };
    }
}

const FILTERS: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: 'All statuses' },
    { value: 'healthy', label: 'Healthy' },
    { value: 'action', label: 'Needs action' },
    { value: 'disabled', label: 'Disabled' },
];

/** The Integrations hub body: what is connected, what is healthy, what is missing and what to do next. `only` narrows it to one tab. */
export function IntegrationsHub({ only }: { only?: Category }) {
    const list = useQuery(orpc.plugins.list.queryOptions({ input: {} }));
    const platformStatus = useQuery(orpc.codeHost.platforms.queryOptions({ input: {} }));
    const providerStatus = useQuery(orpc.plugins.providers.queryOptions({ input: {} }));
    const { canWrite, isAdmin } = useAuth();
    const switcher = usePlatformSwitch();
    const [checks, setChecks] = useState<Record<string, CheckResult>>({});
    const [openId, setOpenId] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState<StatusFilter>('all');

    const platformById = useMemo(() => new Map((platformStatus.data?.platforms ?? []).map((platform) => [platform.id, platform])), [platformStatus.data]);
    const readinessById = useMemo(() => new Map((providerStatus.data?.providers ?? []).map((provider) => [provider.id, { ready: provider.ready, detail: provider.detail }])), [providerStatus.data]);
    const plugins: Plugin[] = list.data?.plugins ?? [];
    const entries = useMemo(
        () => plugins.map((plugin): Entry & { plugin: Plugin } => ({ plugin, status: statusOf(plugin, { platform: platformById.get(plugin.id), readiness: readinessById.get(plugin.id), check: checks[plugin.id] }) })),
        [plugins, platformById, readinessById, checks],
    );
    const installEnabled = list.data?.installEnabled ?? false;

    if (list.isLoading) return <PageLoading />;
    if (list.isError) return <PageError title="Could not load the integrations" error={list.error} onRetry={() => void list.refetch()} />;

    const counts = countStatuses(entries);
    const step = nextStep(entries);
    const scoped = only ? entries.filter((entry) => categoryOf(entry.plugin.kind) === only) : entries;
    const showFilters = scoped.length > FILTER_THRESHOLD;
    const visible = showFilters ? filterEntries(scoped, query, filter) : scoped;
    const categories = only ? [only] : CATEGORY_ORDER;

    return (
        <div className="grid gap-8">
            <PageHeader
                title={only ? CATEGORY_LABEL[only] : 'Integrations'}
                description={only ? CATEGORY_PURPOSE[only] : 'What the platform is connected to, whether each part is healthy, and what to do next.'}
            />
            {list.data?.loadErrors.length ? (
                <Notice tone="err" title="Some plugins could not be loaded">
                    {list.data.loadErrors.map((entry) => <span key={entry.source} className="block"><code>{entry.source}</code>: {entry.error}</span>)}
                </Notice>
            ) : null}

            {only ? null : <AtAGlance counts={counts} step={step} onOpen={setOpenId} />}
            {only && step.category === only && step.kind !== 'done' ? <NextStepBanner step={step} onOpen={setOpenId} /> : null}

            {showFilters ? (
                <div className="flex flex-wrap items-end gap-3">
                    <div className="relative min-w-56 flex-1">
                        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input className="pl-8" type="search" placeholder="Search integrations" aria-label="Search integrations" value={query} onChange={(event) => setQuery(event.target.value)} />
                    </div>
                    <SelectField value={filter} options={FILTERS} onChange={(value) => setFilter(value as StatusFilter)} className="w-44" />
                </div>
            ) : null}

            {categories.map((category) => {
                const inCategory = visible.filter((entry) => categoryOf(entry.plugin.kind) === category);
                const total = scoped.filter((entry) => categoryOf(entry.plugin.kind) === category).length;
                const guide = emptyGuide(category);
                const platforms = inCategory.map((entry) => platformById.get(entry.plugin.id)).filter((platform): platform is Platform => Boolean(platform));
                return (
                    <section key={category} className="grid gap-3" aria-labelledby={`cat-${category}`}>
                        {only ? null : (
                            <div className="flex items-start gap-3">
                                <span className="mt-0.5 text-muted-foreground [&_svg]:size-5" aria-hidden="true">{CATEGORY_ICON[category]}</span>
                                <div>
                                    <h2 id={`cat-${category}`} className="text-lg font-semibold tracking-tight">{CATEGORY_LABEL[category]}</h2>
                                    <p className="text-sm text-muted-foreground">{CATEGORY_PURPOSE[category]}</p>
                                </div>
                            </div>
                        )}
                        {total === 0 ? (
                            <EmptyState icon={CATEGORY_ICON[category]} title={guide.title} action={guide.action}>{guide.text}</EmptyState>
                        ) : inCategory.length === 0 ? (
                            <p className="text-sm text-muted-foreground">Nothing matches the search or filter.</p>
                        ) : category === 'connections' ? (
                            platformStatus.isLoading ? (
                                <p className="text-sm text-muted-foreground">Reading the platforms…</p>
                            ) : platformStatus.isError ? (
                                <Notice tone="err" title="Cannot read the platforms">
                                    <span className="block">{platformStatus.error.message}</span>
                                    <Button size="sm" variant="outline" className="mt-2" onClick={() => void platformStatus.refetch()}>Retry</Button>
                                </Notice>
                            ) : platforms.length ? (
                                <ConnectionHealthTable
                                    platforms={platforms}
                                    canWrite={canWrite}
                                    canSwitchOff={isAdmin}
                                    busyId={switcher.pendingId}
                                    onConfigure={setOpenId}
                                    onEnable={(id) => { setOpenId(id); switcher.enable(id); }}
                                    onDisable={(id) => switcher.set(id, false)}
                                />
                            ) : (
                                <p className="text-sm text-muted-foreground">The platform list did not include these plugins. Reload to try again.</p>
                            )
                        ) : category === 'ai' ? (
                            <ProviderHealthTable
                                plugins={inCategory.map(({ plugin }) => plugin)}
                                readinessById={readinessById}
                                checks={checks}
                                canWrite={canWrite}
                                onConfigure={setOpenId}
                                onChecked={(id, result) => setChecks((current) => ({ ...current, [id]: result }))}
                            />
                        ) : (
                            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                                {inCategory.map(({ plugin }) => (
                                    <IntegrationCard
                                        key={plugin.id}
                                        plugin={plugin}
                                        platform={platformById.get(plugin.id)}
                                        readiness={readinessById.get(plugin.id)}
                                        check={checks[plugin.id]}
                                        onChecked={(result) => setChecks((current) => ({ ...current, [plugin.id]: result }))}
                                        installEnabled={installEnabled}
                                        open={openId === plugin.id}
                                        onOpenChange={(open) => setOpenId(open ? plugin.id : null)}
                                    />
                                ))}
                            </div>
                        )}
                        {category === 'ai' && total > 0 ? (
                            <p className="text-sm text-muted-foreground">Which AI serves which work is decided under <Link to="/routing" className="underline underline-offset-4">AI routing</Link>.</p>
                        ) : null}
                        {category === 'connections' && total > 0 ? (
                            <p className="text-sm text-muted-foreground">Connections are tied to each other under <Link to="/links" className="underline underline-offset-4">Project rules</Link>, for example Jira tickets solved in a GitHub repository.</p>
                        ) : null}
                        {category === 'knowledge' && total > 0 ? (
                            <Button asChild size="sm" variant="outline" className="w-fit"><Link to="/knowledge">Add a knowledge source</Link></Button>
                        ) : null}
                    </section>
                );
            })}

            <section className="grid gap-3">
                <InstallCard enabled={installEnabled} />
            </section>

            {openId ? (() => {
                const plugin = plugins.find((entry) => entry.id === openId);
                if (!plugin) return null;
                const category = categoryOf(plugin.kind);
                // Cards render their own sheet; the tables need one shared sheet.
                if (category !== 'connections' && category !== 'ai') return null;
                return (
                    <IntegrationSheet
                        plugin={plugin}
                        open
                        onOpenChange={(open) => setOpenId(open ? plugin.id : null)}
                        platform={platformById.get(plugin.id)}
                        readiness={readinessById.get(plugin.id)}
                        check={checks[plugin.id]}
                        onChecked={(result) => setChecks((current) => ({ ...current, [plugin.id]: result }))}
                        installEnabled={installEnabled}
                    />
                );
            })() : null}
        </div>
    );
}

/** Three meaningful numbers and the one next step: never an empty tile. */
function AtAGlance({ counts, step, onOpen }: { counts: ReturnType<typeof countStatuses>; step: NextStep; onOpen: (id: string) => void }) {
    return (
        <section className="grid gap-3" aria-label="At a glance">
            <NextStepBanner step={step} onOpen={onOpen} />
            {counts.total ? (
                <div className="grid grid-cols-3 gap-3">
                    <Stat label="Connected & healthy" value={counts.healthy} tone={counts.healthy ? 'ok' : 'plain'} />
                    <Stat label="Need action" value={counts.needsAction} tone={counts.needsAction ? 'warn' : 'plain'} />
                    <Stat label="Disabled" value={counts.disabled} />
                </div>
            ) : null}
        </section>
    );
}

function NextStepBanner({ step, onOpen }: { step: NextStep; onOpen: (id: string) => void }) {
    const tone = step.kind === 'done' ? 'ok' : step.kind === 'optional' ? 'info' : 'warn';
    const target =
        step.pluginId ? (
            <Button size="sm" onClick={() => onOpen(step.pluginId!)}>Open</Button>
        ) : step.category === 'connections' ? (
            <Button size="sm" asChild><Link to="/bot">Go to connections</Link></Button>
        ) : step.category ? (
            <Button size="sm" asChild><Link to="/plugins" search={{ kind: step.category } as never}>Go to {CATEGORY_LABEL[step.category]}<ArrowRightIcon /></Link></Button>
        ) : null;
    return (
        <Notice tone={tone} title={<span className="inline-flex items-center gap-1.5">{step.kind === 'done' ? <CheckCircle2Icon className="size-4" /> : null}{step.kind === 'required' ? 'Next step: ' : step.kind === 'fix' ? 'Needs a fix: ' : ''}{step.title}</span>}>
            <span className="flex flex-wrap items-center justify-between gap-3">
                <span>{step.detail}</span>
                {target}
            </span>
        </Notice>
    );
}
