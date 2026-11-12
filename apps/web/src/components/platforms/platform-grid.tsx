import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Switch } from '@n0safe-labs/ui/components/shadcn/switch';
import { StatusBadge, type Tone, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Platform } from './plugin-card';

export const CAPABILITY_LABEL: Record<string, string> = { 'work-source': 'Source of work', 'code-host': 'Code host' };

export function stateOf(platform: Platform): { tone: Tone; label: string } {
    if (!platform.enabled) return { tone: 'plain', label: 'Off' };
    if (!platform.configured) return { tone: 'warn', label: 'Needs setup' };
    if (platform.warnings.length) return { tone: 'warn', label: 'Needs attention' };
    return { tone: 'ok', label: 'Connected' };
}

/**
 * Turn a platform on or off. The first-run setup session may only use /code-host, so enabling always goes through
 * `codeHost.enable`; turning off is `plugins.setEnabled` (admin only, the server refuses the last sign-in platform).
 */
export function usePlatformSwitch() {
    const queryClient = useQueryClient();
    const done = () => {
        void invalidateRouters(queryClient, 'codeHost');
        void invalidateRouters(queryClient, 'plugins');
    };
    const onError = (error: Error) => toast.error(error.message);
    const enable = useMutation(orpc.codeHost.enable.mutationOptions({ onSuccess: done, onError }));
    const disable = useMutation(orpc.plugins.setEnabled.mutationOptions({ onSuccess: done, onError }));
    return {
        pending: enable.isPending || disable.isPending,
        pendingId: enable.variables?.platform ?? disable.variables?.pluginId,
        enable: (platform: string) => enable.mutate({ platform }),
        set: (platform: string, on: boolean) => (on ? enable.mutate({ platform }) : disable.mutate({ pluginId: platform, enabled: false })),
    };
}

export function PlatformGrid({ platforms, selected, onSelect, canSwitchOff, canWrite, switcher }: {
    platforms: Platform[]; selected: string | undefined; onSelect: (id: string) => void; canSwitchOff: boolean; canWrite: boolean; switcher: ReturnType<typeof usePlatformSwitch>;
}) {
    return (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {platforms.map((platform) => {
                const state = stateOf(platform);
                const busy = switcher.pending && switcher.pendingId === platform.id;
                const locked = !canWrite || busy || (platform.enabled && !canSwitchOff);
                return (
                    <div key={platform.id} className={cn('grid content-start gap-3 rounded-lg border bg-card p-4 transition-colors', selected === platform.id && 'border-primary ring-3 ring-primary/20')}>
                        <div className="flex items-start justify-between gap-3">
                            <button type="button" aria-pressed={selected === platform.id} onClick={() => onSelect(platform.id)} className="min-w-0 flex-1 text-left font-medium hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                                {platform.name}
                            </button>
                            <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                                Use this platform
                                <Switch checked={platform.enabled} disabled={locked} onCheckedChange={(on) => switcher.set(platform.id, on)} aria-label={`Use ${platform.name}`} />
                            </label>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                            {platform.provides.map((capability) => <Badge key={capability} variant="secondary">{CAPABILITY_LABEL[capability] ?? capability}</Badge>)}
                            {platform.canSignIn ? <Badge variant="outline">Can sign people in</Badge> : null}
                        </div>
                        {platform.enabled && platform.bot ? <p className="truncate text-sm text-muted-foreground">Bot: <span className="text-foreground">{platform.bot.name}</span> ({platform.bot.handle})</p> : null}
                        {platform.enabled && platform.warnings.length ? (
                            <ul className="grid gap-0.5 text-xs text-warning">
                                {platform.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                            </ul>
                        ) : null}
                    </div>
                );
            })}
        </div>
    );
}
