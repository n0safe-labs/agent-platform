import { useQuery } from '@tanstack/react-query';
import { ActivityIcon, CloudOffIcon, CpuIcon, GlobeIcon, HeartPulseIcon, KeyRoundIcon, ServerIcon, ShieldQuestionIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ListSkeleton, StatusBadge, type Tone } from '@/components/app/kit';
import { apiBaseUrl, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

interface HealthBody {
    status: string;
    timestamp: string;
    database: { ok: boolean; latencyMs: number; error?: string };
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex items-start justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{label}</span>
            <span className="text-right">{children}</span>
        </div>
    );
}

function StatusCard({ icon, title, tone, badge, description, children }: { icon: ReactNode; title: string; tone: Tone; badge: string; description: string; children?: ReactNode }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">{icon} {title}</CardTitle>
                <CardDescription>{description}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2">
                <StatusBadge tone={tone}>{badge}</StatusBadge>
                {children}
            </CardContent>
        </Card>
    );
}

/**
 * Operations cards built only from what the deployment reports. Where the API has no fact (HA topology, SLA history,
 * air-gap attestation) the card says so instead of inventing a green state.
 */
export function StatusCards() {
    const health = useQuery<HealthBody>({
        queryKey: ['governance', 'health'],
        queryFn: async () => {
            const response = await fetch(`${apiBaseUrl}/health`, { credentials: 'include' });
            const body = (await response.json().catch(() => null)) as HealthBody | null;
            if (!response.ok || !body) throw new Error(`Health check failed (${response.status})`);
            return body;
        },
        retry: false,
        refetchInterval: 30_000,
    });
    const runtime = useQuery(orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }));
    const capabilities = useQuery(orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }));
    const settings = useQuery(orpc.settings.overview.queryOptions({ input: { scope: 'global' } }));

    const allSettings = (settings.data?.groups ?? []).flatMap((group) => group.settings);
    const webMode = allSettings.find((setting) => setting.key === 'web.mode');
    const envOverrides = allSettings.filter((setting) => setting.envSet && setting.env);
    const providers = runtime.data?.providers ?? [];
    const availableProviders = providers.filter((provider) => provider.available);
    const caps = capabilities.data;
    const enabledCaps = caps ? (['docker', 'git', 'shell', 'browser', 'lsp', 'mcp'] as const).filter((key) => caps[key]) : [];

    const loading = health.isLoading || runtime.isLoading || capabilities.isLoading || settings.isLoading;

    return (
        <div className="grid gap-4">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h2 className="text-lg font-semibold">Operations status</h2>
                    <p className="text-sm text-muted-foreground">Only reported facts. Unknown or unsupported items are labelled as such.</p>
                </div>
            </div>

            {loading ? <ListSkeleton rows={3} /> : null}

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                <StatusCard
                    icon={<HeartPulseIcon className="size-4" />}
                    title="API & database"
                    tone={health.isError ? 'err' : health.data?.database.ok ? 'ok' : 'err'}
                    badge={health.isError ? 'Unreachable' : health.data ? `${health.data.status} · db ${health.data.database.latencyMs}ms` : 'Unknown'}
                    description="GET /health: the one liveness check the public API exposes."
                >
                    {health.isError ? <p className="text-xs text-muted-foreground">{health.error instanceof Error ? health.error.message : 'The health endpoint did not answer.'}</p> : null}
                    {health.data?.database.error ? <p className="text-xs text-destructive">{health.data.database.error}</p> : null}
                    {health.data ? <Fact label="Checked"><span className="text-xs text-muted-foreground">{relativeTime(health.data.timestamp)}</span></Fact> : null}
                </StatusCard>

                <StatusCard
                    icon={<CpuIcon className="size-4" />}
                    title="Worker runtime"
                    tone={runtime.isError ? 'err' : runtime.data?.workerRuntime.ok ? 'ok' : 'warn'}
                    badge={runtime.isError ? 'Unavailable' : runtime.data ? `${runtime.data.workerRuntime.name} · ${runtime.data.workerRuntime.ok ? 'ready' : 'not ready'}` : 'Unknown'}
                    description="The worker runtime and AHP protocol the job controller reports."
                >
                    {runtime.data?.workerRuntime.detail ? <p className="text-xs text-muted-foreground">{runtime.data.workerRuntime.detail}</p> : null}
                    <Fact label="AHP protocol"><span className="font-mono text-xs">{runtime.data?.ahpProtocolVersion ?? '—'}</span></Fact>
                </StatusCard>

                <StatusCard
                    icon={<GlobeIcon className="size-4" />}
                    title="Model providers"
                    tone={providers.length && availableProviders.length ? 'ok' : providers.length ? 'err' : 'plain'}
                    badge={providers.length ? `${availableProviders.length} / ${providers.length} available` : 'None reported'}
                    description="Provider readiness as the runtime reports it; a key on disk is not proof of availability."
                >
                    {providers.length ? providers.map((provider) => (
                        <Fact key={provider.id} label={provider.name}><StatusBadge tone={provider.available ? 'ok' : 'err'}>{provider.available ? 'available' : 'unavailable'}</StatusBadge></Fact>
                    )) : <p className="text-xs text-muted-foreground">No provider was reported. Nothing is assumed.</p>}
                </StatusCard>

                <StatusCard
                    icon={<ActivityIcon className="size-4" />}
                    title="Runtime capabilities"
                    tone={caps ? 'info' : 'plain'}
                    badge={caps ? `${enabledCaps.length} of 6 core features` : 'Unknown'}
                    description="What the configured runtime can really do; false is a fact, not a promise."
                >
                    {caps ? (
                        <>
                            <div className="flex flex-wrap gap-1">
                                {(['docker', 'git', 'shell', 'browser', 'lsp', 'mcp'] as const).map((key) => (
                                    <StatusBadge key={key} tone={caps[key] ? 'ok' : 'plain'}>{key}</StatusBadge>
                                ))}
                            </div>
                            {Object.keys(caps.unavailable).length ? (
                                <details className="text-xs text-muted-foreground">
                                    <summary className="cursor-pointer">Why {Object.keys(caps.unavailable).length} feature{Object.keys(caps.unavailable).length === 1 ? ' is' : 's are'} unavailable</summary>
                                    <ul className="mt-1 list-disc pl-4">
                                        {Object.entries(caps.unavailable).map(([feature, reason]) => <li key={feature}><span className="font-mono">{feature}</span>: {reason}</li>)}
                                    </ul>
                                </details>
                            ) : null}
                        </>
                    ) : <p className="text-xs text-muted-foreground">Capabilities were not reported.</p>}
                </StatusCard>

                <StatusCard
                    icon={<CloudOffIcon className="size-4" />}
                    title="Air-gapped posture"
                    tone={webMode?.value === 'off' ? 'warn' : 'info'}
                    badge={webMode ? `agent web access: ${String(webMode.value)}` : 'Web mode unknown'}
                    description="There is no air-gap attestation endpoint. This card only reflects the egress settings that are exposed."
                >
                    <Fact label="Web access (web.mode)"><span className="text-xs">{webMode ? `${String(webMode.value)} · ${webMode.source}` : 'not reported'}</span></Fact>
                    <Fact label="Browser tool"><span className="text-xs">{caps ? (caps.browser ? 'available' : 'unavailable') : 'not reported'}</span></Fact>
                    <p className="text-xs text-muted-foreground">
                        Even with web access off and no browser tool, the deployment may still reach registries or model APIs. Do not read this as proof of an
                        offline network.
                    </p>
                </StatusCard>

                <StatusCard
                    icon={<KeyRoundIcon className="size-4" />}
                    title="Environment exposure"
                    tone={envOverrides.length ? 'info' : 'plain'}
                    badge={envOverrides.length ? `${envOverrides.length} deployment overrides` : 'No known overrides'}
                    description="Which environment variables supply deployment defaults for known settings. Values are never returned."
                >
                    {envOverrides.length ? (
                        <ul className="grid gap-1">
                            {envOverrides.map((setting) => (
                                <li key={setting.key} className="flex items-center justify-between gap-2 text-xs">
                                    <code className="truncate font-mono">{setting.env}</code>
                                    <span className="shrink-0 text-muted-foreground">{setting.label}</span>
                                </li>
                            ))}
                        </ul>
                    ) : <p className="text-xs text-muted-foreground">No known setting is currently supplied by an environment variable.</p>}
                </StatusCard>

                <StatusCard
                    icon={<ServerIcon className="size-4" />}
                    title="High availability"
                    tone="warn"
                    badge="Not reported"
                    description="No replica, leader or failover state is exposed by this API."
                >
                    <p className="text-xs text-muted-foreground">
                        The dashboard sees one API process and one worker runtime. Whether they run behind a load balancer, share a database or fail over is a
                        deployment fact this console cannot verify.
                    </p>
                </StatusCard>

                <StatusCard
                    icon={<ShieldQuestionIcon className="size-4" />}
                    title="SLA / uptime"
                    tone="warn"
                    badge="No SLA data"
                    description="There is no uptime history, SLO, incident feed or contractual SLA in the API."
                >
                    <p className="text-xs text-muted-foreground">
                        The only timing fact is the current health latency. Availability over time must come from your monitoring, not from this page.
                    </p>
                </StatusCard>
            </div>
        </div>
    );
}
