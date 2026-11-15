import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRightIcon, CheckIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { Platform } from './plugin-card';

/**
 * One row per platform: what it can do, whether it is connected, how many organizations/installations it reaches,
 * which optional GitHub packs are on, and what still needs attention. The honest cross-platform view.
 */
export function IntegrationMatrix({ platforms }: { platforms: Platform[] }) {
    const enabled = platforms.filter((platform) => platform.enabled);
    const statuses = useQueries({
        queries: enabled.map((platform) => ({ ...orpc.codeHost.status.queryOptions({ input: { platform: platform.id } }), staleTime: 30_000 })),
    });
    if (!enabled.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle>Platform integration check</CardTitle>
                <CardDescription>What each connected platform can actually do right now: identity, reach, optional capability packs and warnings.</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto px-0">
                <table className="w-full min-w-[52rem] text-sm">
                    <thead>
                        <tr className="border-b text-left text-xs tracking-wide text-muted-foreground uppercase">
                            <th className="px-6 py-2 font-medium">Platform</th>
                            <th className="px-3 py-2 font-medium">Provides</th>
                            <th className="px-3 py-2 font-medium">Identity</th>
                            <th className="px-3 py-2 font-medium">Reach</th>
                            <th className="px-3 py-2 font-medium">Capability packs</th>
                            <th className="px-6 py-2 font-medium">Health</th>
                        </tr>
                    </thead>
                    <tbody>
                        {enabled.map((platform, index) => {
                            const status = statuses[index]?.data;
                            const orgs = status?.installations.filter((installation) => installation.accountType === 'Organization') ?? [];
                            const repos = status?.repositories.length ?? 0;
                            const warnings = [...platform.warnings, ...(status?.warnings ?? [])];
                            const features = status?.features ?? [];
                            return (
                                <tr key={platform.id} className="border-b align-top last:border-0">
                                    <td className="px-6 py-3">
                                        <Link to="/bot" className="inline-flex items-center gap-1 font-medium hover:underline">{platform.name}<ArrowUpRightIcon className="size-3" /></Link>
                                    </td>
                                    <td className="px-3 py-3">
                                        <div className="flex flex-wrap gap-1">{platform.provides.map((entry) => <Badge key={entry} variant="secondary" className="font-normal">{entry === 'work-source' ? 'Work' : 'Code'}</Badge>)}</div>
                                    </td>
                                    <td className="px-3 py-3">
                                        {platform.bot ? <span className="break-all">{platform.bot.handle}</span> : <span className="text-muted-foreground">Not set up</span>}
                                    </td>
                                    <td className="px-3 py-3">
                                        <span className="block">{repos} repositor{repos === 1 ? 'y' : 'ies'}</span>
                                        {status ? <span className="text-xs text-muted-foreground">{orgs.length} organization{orgs.length === 1 ? '' : 's'} · {status.installations.length} installation{status.installations.length === 1 ? '' : 's'}</span> : null}
                                    </td>
                                    <td className="px-3 py-3">
                                        {features.length ? <div className="flex flex-wrap gap-1">{features.slice(0, 6).map((feature) => <Badge key={feature} variant="outline" className="font-normal">{feature}</Badge>)}{features.length > 6 ? <Badge variant="outline" className="font-normal">+{features.length - 6}</Badge> : null}</div> : <span className="text-xs text-muted-foreground">Core only</span>}
                                    </td>
                                    <td className="px-6 py-3">
                                        {warnings.length ? (
                                            <span className="flex items-start gap-1 text-xs text-warning"><TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />{warnings.length} warning{warnings.length === 1 ? '' : 's'}</span>
                                        ) : (
                                            <StatusBadge tone={platform.configured ? 'ok' : 'warn'}>{platform.configured ? <><CheckIcon className="size-3" />Ready</> : 'Needs setup'}</StatusBadge>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </CardContent>
        </Card>
    );
}
