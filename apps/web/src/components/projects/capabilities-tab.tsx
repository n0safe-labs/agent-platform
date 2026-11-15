import { useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, BotIcon, CircleCheckIcon, GlobeIcon, ServerIcon, TerminalIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Notice, StatusBadge } from '@/components/app/kit';
import { Section } from '@/components/projects/section';
import { capabilityMatrix, runtimePreview, type CapabilityContext, type Level } from '@/components/projects/capabilities-model';
import type { TabProps } from '@/components/projects/types';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const LEVEL: Record<Level, { tone: 'ok' | 'warn' | 'err'; label: string }> = {
    safe: { tone: 'ok', label: 'Safe' },
    caution: { tone: 'warn', label: 'Careful' },
    risky: { tone: 'err', label: 'Risky' },
};

const WEB_MODES = ['off', 'allowlist', 'public'] as const;
type WebMode = (typeof WEB_MODES)[number];

/** Everything the project draft allows, plus what the chosen runtime will actually hand the agent. */
export function CapabilitiesTab({ draft, where }: TabProps) {
    const { isAdmin } = useAuth();
    const scope = `${where.platform}:${where.id}`;
    const plugins = useQuery(orpc.plugins.list.queryOptions({ input: {} }));
    const servers = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled: isAdmin });
    const health = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }) });
    const settings = useQuery(orpc.settings.overview.queryOptions({ input: { scope } }));

    const pluginsList = plugins.data?.plugins ?? [];
    const providerName = pluginsList.find((plugin) => plugin.id === draft.provider || plugin.aliases.includes(draft.provider))?.name;
    const harnessName = pluginsList.find((plugin) => plugin.kind === 'harness' && plugin.id === draft.harness)?.name;
    const webSetting = (settings.data?.groups ?? []).flatMap((group) => group.settings).find((setting) => setting.key === 'web.mode');
    const webMode = typeof webSetting?.value === 'string' && (WEB_MODES as readonly string[]).includes(webSetting.value) ? (webSetting.value as WebMode) : undefined;

    const context: CapabilityContext = {
        providerName,
        harnessName,
        runtime: health.data?.workerRuntime.name,
        webMode,
        mcpServers: servers.data?.servers.map((server) => ({ name: server.name, enabled: server.enabled })),
    };
    const rows = capabilityMatrix(draft, context);
    const preview = runtimePreview(draft, context);

    return (
        <div className="grid gap-8">
            <Notice tone="info" title="Read from the draft">
                This page shows the values currently in this form, including edits you have not saved yet. It never runs a job.
            </Notice>

            <Section title="Selected runtime" hint="The code that drives jobs here and the model they talk to. Routing rules may override the provider and model at run time.">
                <dl className="grid gap-x-6 gap-y-2 rounded-lg border p-3 text-sm sm:grid-cols-[9rem_1fr]">
                    <dt className="text-muted-foreground">Worker runtime</dt>
                    <dd className="flex items-center gap-2"><TerminalIcon className="size-4 text-muted-foreground" aria-hidden="true" />{preview.runtime}</dd>
                    <dt className="text-muted-foreground">Provider</dt>
                    <dd>{preview.provider}</dd>
                    <dt className="text-muted-foreground">Model</dt>
                    <dd>{preview.model}</dd>
                    <dt className="text-muted-foreground">Harness</dt>
                    <dd className="flex items-center gap-2"><BotIcon className="size-4 text-muted-foreground" aria-hidden="true" />{preview.harness}</dd>
                </dl>
            </Section>

            <Section title="What the agent gets" hint="Capabilities of this runtime, after the toolbox preset, the web setting and the target kind are applied.">
                <ul className="grid gap-2 sm:grid-cols-2">
                    {preview.capabilities.map((capability) => (
                        <li key={capability.key} className="flex items-start gap-2 rounded-lg border p-3">
                            {capability.on ? (
                                <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                            ) : (
                                <span className="mt-0.5 size-4 shrink-0 rounded-full border" aria-hidden="true" />
                            )}
                            <div className="min-w-0">
                                <p className="text-sm font-medium">{capability.label}: {capability.on ? 'Yes' : 'No'}</p>
                                <p className="text-xs text-muted-foreground">{capability.detail}</p>
                            </div>
                        </li>
                    ))}
                </ul>
            </Section>

            {preview.warnings.length ? (
                <Section title="Conflicts to resolve" hint="Choices that fight each other or that would refuse jobs outright.">
                    <ul className="grid gap-2">
                        {preview.warnings.map((warning) => (
                            <li key={warning.code}>
                                <Notice tone={warning.level === 'risky' ? 'err' : 'warn'} title={warning.level === 'risky' ? 'Will not work' : 'Worth knowing'}>
                                    {warning.message}
                                </Notice>
                            </li>
                        ))}
                    </ul>
                </Section>
            ) : (
                <Notice tone="ok" title="No conflicts">The runtime, toolbox, autonomy and limits agree with each other.</Notice>
            )}

            <Section title="Capability matrix" hint="What this project allows at a glance. “Careful” means it can change code, reach outside, or has no cap.">
                <ul className="grid gap-2">
                    {rows.map((row) => (
                        <li key={row.key} className="grid gap-1 rounded-lg border p-3 sm:grid-cols-[11rem_1fr_auto] sm:items-start sm:gap-3">
                            <p className="text-sm font-medium">{row.label}</p>
                            <div className="min-w-0">
                                <p className="text-sm">{row.value}</p>
                                {row.detail ? <p className="text-xs text-muted-foreground">{row.detail}</p> : null}
                            </div>
                            <StatusBadge tone={LEVEL[row.level].tone} className="justify-self-start sm:justify-self-end">{LEVEL[row.level].label}</StatusBadge>
                        </li>
                    ))}
                </ul>
            </Section>

            <Section title="Sources of reach" hint="Where the agent's outside access comes from. The MCP list is only visible to administrators.">
                <div className="flex flex-wrap gap-2">
                    <Badge variant="outline" className="gap-1.5 font-normal"><GlobeIcon className="size-3.5" />Web: {webMode ?? 'not loaded'}</Badge>
                    <Badge variant="outline" className="gap-1.5 font-normal"><ServerIcon className="size-3.5" />MCP: {preview.capabilities.find((entry) => entry.key === 'mcp')?.detail}</Badge>
                    <Badge variant="outline" className="gap-1.5 font-normal"><AlertTriangleIcon className="size-3.5" />{preview.warnings.length} conflict{preview.warnings.length === 1 ? '' : 's'}</Badge>
                </div>
            </Section>
        </div>
    );
}
