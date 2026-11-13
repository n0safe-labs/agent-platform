import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BellIcon, BookOpenIcon, BrainCircuitIcon, EllipsisIcon, GitBranchIcon, PuzzleIcon, ScrollTextIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { StatusBadge, toast } from '@/components/app/kit';
import { IntegrationSheet } from './integration-sheet';
import type { CheckResult, Platform, Plugin, Readiness } from './plugin-card';
import { ACTION_LABEL, agentCapabilities, primaryActionOf, statusOf, whatItGives, type PluginKind } from '@/lib/integrations';
import { invalidateRouters, orpc } from '@/lib/api';

const KIND_ICON: Record<PluginKind, ReactNode> = {
    platform: <GitBranchIcon />,
    'agent-provider': <BrainCircuitIcon />,
    harness: <ScrollTextIcon />,
    notifier: <BellIcon />,
    knowledge: <BookOpenIcon />,
    extension: <PuzzleIcon />,
};
const KIND_NOUN: Record<PluginKind, string> = { platform: 'Connection', 'agent-provider': 'AI provider', harness: 'Harness', notifier: 'Notification', knowledge: 'Knowledge connector', extension: 'Extension' };
const ACCESS_TONE = { read: 'info', write: 'warn', run: 'plain' } as const;

/** One integration: icon, name, what it gives, a clear status, what agents may do with it, one main action and a menu for the rest. */
export function IntegrationCard({ plugin, platform, readiness, check, onChecked, installEnabled, open, onOpenChange }: {
    plugin: Plugin;
    platform?: Platform;
    readiness?: Readiness;
    check?: CheckResult;
    onChecked: (result: CheckResult) => void;
    installEnabled: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const queryClient = useQueryClient();
    const status = statusOf(plugin, { platform, readiness, check });
    const action = primaryActionOf(plugin, status);
    const caps = agentCapabilities(plugin);
    const setEnabled = useMutation(
        orpc.plugins.setEnabled.mutationOptions({
            onSuccess: () => {
                void invalidateRouters(queryClient, 'plugins');
                if (plugin.kind === 'platform') void invalidateRouters(queryClient, 'codeHost');
            },
            onError: (error: Error) => toast.error(error.message),
        }),
    );
    const isPlatform = plugin.kind === 'platform';

    const primary =
        action === 'enable' ? (
            <Button size="sm" disabled={setEnabled.isPending} onClick={() => setEnabled.mutate({ pluginId: plugin.id, enabled: true })}>{ACTION_LABEL.enable}</Button>
        ) : action === 'connect' ? (
            <Button size="sm" asChild><Link to="/bot" search={{ platform: plugin.id } as never}>{ACTION_LABEL.connect}</Link></Button>
        ) : (
            <Button size="sm" variant={action === 'configure' ? 'outline' : 'default'} onClick={() => onOpenChange(true)}>{ACTION_LABEL[action]}</Button>
        );

    return (
        <div id={`plugin-${plugin.id}`} className="grid scroll-mt-20 content-start gap-3 rounded-lg border bg-card p-4">
            <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-5" aria-hidden="true">{KIND_ICON[plugin.kind]}</span>
                <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{plugin.name}</p>
                    <p className="text-xs text-muted-foreground">{KIND_NOUN[plugin.kind]}{plugin.source === 'external' ? ' · external' : ''}</p>
                </div>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="-mr-2 -mt-1 size-8" aria-label={`More actions for ${plugin.name}`}><EllipsisIcon /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => onOpenChange(true)}>Settings and health check</DropdownMenuItem>
                        {isPlatform && plugin.enabled ? <DropdownMenuItem asChild><Link to="/bot" search={{ platform: plugin.id } as never}>{platform?.configured ? 'Manage the bot' : 'Set up the bot'}</Link></DropdownMenuItem> : null}
                        {plugin.homepage ? <DropdownMenuItem asChild><a href={plugin.homepage} target="_blank" rel="noreferrer">Documentation</a></DropdownMenuItem> : null}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={setEnabled.isPending} onSelect={() => setEnabled.mutate({ pluginId: plugin.id, enabled: !plugin.enabled })}>{plugin.enabled ? 'Disable' : 'Enable'}</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            <p className="text-sm text-muted-foreground">{whatItGives(plugin)}</p>
            <div>
                <StatusBadge tone={status.tone} className="h-auto whitespace-normal py-0.5 text-left">{status.label}</StatusBadge>
                {status.detail && status.state === 'healthy' ? <p className="mt-1 text-xs text-muted-foreground">{status.detail}</p> : null}
            </div>
            {caps.length ? (
                <div className="flex flex-wrap gap-1.5" aria-label="What agents can do with it">
                    {caps.map((capability) => <StatusBadge key={capability.label} tone={ACCESS_TONE[capability.access]}>{capability.label}</StatusBadge>)}
                </div>
            ) : null}
            <div className="flex items-center gap-2">{primary}</div>
            <IntegrationSheet plugin={plugin} open={open} onOpenChange={onOpenChange} platform={platform} readiness={readiness} check={check} onChecked={onChecked} installEnabled={installEnabled} />
        </div>
    );
}
