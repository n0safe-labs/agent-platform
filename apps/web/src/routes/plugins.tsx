import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { EmptyState, Notice, PageHeader, StatusBadge } from '@/components/app/kit';
import { InstallCard } from '@/components/platforms/install-card';
import { PluginCard, healthOf } from '@/components/platforms/plugin-card';
import type { Plugin } from '@/components/platforms/plugin-card';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/plugins')({
    head: () => ({ meta: [{ title: 'Integrations · Agent Platform' }] }),
    component: PluginsPage,
});

function PluginsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin } = useAuth();
    const list = useQuery({ ...orpc.plugins.list.queryOptions({ input: {} }), enabled: mounted && isAdmin });
    const platformStatus = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: mounted && isAdmin });
    const providerStatus = useQuery({ ...orpc.plugins.providers.queryOptions({ input: {} }), enabled: mounted && isAdmin });
    const rules = useQuery({ ...orpc.routing.list.queryOptions({ input: {} }), enabled: mounted && isAdmin });

    if (mounted && !isAdmin) return <Notice tone="warn" title="Administrators only">Integrations are configured by administrators.</Notice>;

    const plugins = list.data?.plugins ?? [];
    const platforms = plugins.filter((plugin) => plugin.kind === 'platform');
    const providers = plugins.filter((plugin) => plugin.kind === 'agent-provider');
    const harnesses = plugins.filter((plugin) => plugin.kind === 'harness');
    const notifiers = plugins.filter((plugin) => plugin.kind === 'notifier');
    const platformById = new Map((platformStatus.data?.platforms ?? []).map((platform) => [platform.id, platform]));
    const readinessById = new Map((providerStatus.data?.providers ?? []).map((provider) => [provider.id, { ready: provider.ready, detail: provider.detail }]));
    const healthy = (group: Plugin[]) => group.filter((plugin) => healthOf(plugin, platformById.get(plugin.id), readinessById.get(plugin.id)).tone === 'ok').length;
    // What stops each kind from being ready, by name, so the cards above the fold say what to do instead of only counting.
    const attention = (group: Plugin[]) =>
        group
            .map((plugin) => ({ id: plugin.id, name: plugin.name, health: healthOf(plugin, platformById.get(plugin.id), readinessById.get(plugin.id)) }))
            .filter((entry) => entry.health.tone !== 'ok')
            .map((entry) => ({ id: entry.id, text: `${entry.name}: ${entry.health.label.toLowerCase()}` }));
    const installEnabled = list.data?.installEnabled ?? false;
    const ruleCount = rules.data?.rules.length ?? 0;

    return (
        <div className="grid gap-8">
            <PageHeader title="Integrations" description="Everything the platform connects to, in four kinds. Each one says whether it is ready; set up what is not." />
            {list.data?.loadErrors.length ? (
                <Notice tone="err" title="Some plugins could not be loaded">
                    {list.data.loadErrors.map((entry) => <span key={entry.source} className="block"><code>{entry.source}</code>: {entry.error}</span>)}
                </Notice>
            ) : null}
            {!mounted || list.isLoading ? (
                <div className="grid gap-4"><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
            ) : list.isError ? (
                <Notice tone="err" title="Could not load the integrations">
                    {list.error.message}
                    <Button size="sm" variant="outline" className="ml-3" onClick={() => void list.refetch()}>Retry</Button>
                </Notice>
            ) : (
                <>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <Overview step="1" title="Platforms" what="Where requests come from and where code lives." ok={healthy(platforms)} total={platforms.length} hint="Off until you need them; turn on as many as you use." attention={attention(platforms)} />
                        <Overview step="2" title="AI providers" what="Which AI does the work." ok={healthy(providers)} total={providers.length} hint={`${ruleCount} routing ${ruleCount === 1 ? 'rule' : 'rules'} choose between them.`} attention={attention(providers)} />
                        <Overview step="3" title="Harnesses" what="How the agent is instructed." ok={healthy(harnesses)} total={harnesses.length} hint="Each project picks one." attention={attention(harnesses)} />
                        <Overview step="4" title="Notifications" what="Who hears about it, outside the issue thread." ok={healthy(notifiers)} total={notifiers.length} hint="Optional." attention={attention(notifiers)} />
                    </div>

                    <Kind
                        title="Platforms"
                        what={<>Where the bot has an account (GitHub, GitLab, Jira...). Every platform starts off and is turned on when needed; several can be on together. A platform can be a <strong>source of work</strong> (tickets, issues, pull requests: people ask for work there and the bot answers there), a <strong>code host</strong> (repositories: clone, push, pull requests), or both. Platforms are connected to each other under <Link to="/links" className="underline underline-offset-4">Links</Link>: for example Jira tickets solved in a GitHub or GitLab repository.</>}
                    >
                        {platforms.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} installEnabled={installEnabled} platform={platformById.get(plugin.id)} />)}
                    </Kind>

                    <Kind
                        title="AI providers"
                        what={<>Which model does the work. A repository's policy picks one, and <Link to="/routing" className="underline underline-offset-4">AI routing</Link> can send specific work to another. Give each the address or key it needs, then test it. The platform calls the API address itself; each job's worker calls the one under “Address as seen from workers”. Containers cannot reach <code>127.0.0.1</code> of this machine: use <code>host.docker.internal</code> (the service must listen on <code>0.0.0.0</code>).</>}
                    >
                        {providers.length ? providers.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} installEnabled={installEnabled} readiness={readinessById.get(plugin.id)} />) : <EmptyState title="No providers installed" />}
                    </Kind>

                    <Kind
                        title="Harnesses"
                        what={<>The instructions the agent runs under: the system prompt, the rules, and how it ends a run. Edit the built-in one, or install your own as a plugin. Enabled harnesses are available to projects, and each project picks exactly one in its settings; projects that pick none use the first enabled harness you added, or the built-in one. They apply to the platform's own agent (9router and OpenAI-compatible providers); the VS Code hosts (Copilot, Claude, Codex) carry their own prompts.</>}
                    >
                        {harnesses.length ? harnesses.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} installEnabled={installEnabled} />) : <EmptyState title="No harness installed" />}
                    </Kind>

                    <Kind title="Notifications" what="Tell people somewhere else what the bot is doing: a chat channel, or your own tools. Nothing is sent until a notifier is set up and on.">
                        {notifiers.length ? notifiers.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} installEnabled={installEnabled} />) : <EmptyState title="No notifiers installed" />}
                    </Kind>

                    <Kind title="Add a plugin">
                        <InstallCard enabled={installEnabled} />
                    </Kind>
                </>
            )}
        </div>
    );
}

/** One kind of integration: what it is, in a sentence, then its cards. */
function Kind({ title, what, children }: { title: string; what?: ReactNode; children: ReactNode }) {
    return (
        <section className="grid gap-3">
            <div className="space-y-1">
                <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
                {what ? <p className="max-w-3xl text-sm text-muted-foreground">{what}</p> : null}
            </div>
            {children}
        </section>
    );
}

function Overview({ step, title, what, ok, total, hint, attention = [] }: { step: string; title: string; what: string; ok: number; total: number; hint: string; attention?: Array<{ id: string; text: string }> }) {
    return (
        <div className="grid content-start gap-2 rounded-lg border bg-card p-4">
            <div className="flex items-center gap-2">
                <span className="flex size-5 items-center justify-center rounded-full bg-muted text-xs font-semibold">{step}</span>
                <p className="font-medium">{title}</p>
                <StatusBadge tone={ok > 0 ? 'ok' : 'warn'} className="ml-auto">{ok} of {total} ready</StatusBadge>
            </div>
            <p className="text-sm text-muted-foreground">{what}</p>
            <p className="text-xs text-muted-foreground">{hint}</p>
            {attention.length ? (
                <ul className="grid gap-0.5 text-xs">
                    {attention.slice(0, 4).map((entry) => <li key={entry.id}><a href={`#plugin-${entry.id}`} className="text-warning underline-offset-4 hover:underline">{entry.text}</a></li>)}
                    {attention.length > 4 ? <li className="text-muted-foreground">and {attention.length - 4} more</li> : null}
                </ul>
            ) : null}
        </div>
    );
}
