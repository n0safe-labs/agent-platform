import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice, PageHeader, type Tone } from '@/components/app/kit';
import { PlatformGrid, usePlatformSwitch } from '@/components/platforms/platform-grid';
import { OffPlatform, PlatformDetail } from '@/components/platforms/platform-detail';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/bot')({
    head: () => ({ meta: [{ title: 'Platforms · Agent Platform' }] }),
    component: BotPage,
});

function BotPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isAdmin } = useAuth();
    const [picked, setPicked] = useState<string | undefined>(undefined);
    const switcher = usePlatformSwitch();
    // Events (the host's webhooks, plugin changes) keep this fresh: there is no "sync" to press.
    const platformsQuery = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: mounted });

    // The host sends the browser back to the dashboard (never to itself) with a short result in the query string.
    const [banner, setBanner] = useState<{ tone: Tone; text: string } | null>(null);
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const created = params.get('github');
        const installed = params.get('installed');
        const speaker = params.get('speaker');
        const wanted = params.get('platform');
        if (wanted) setPicked(wanted);
        if (created === 'connected') setBanner({ tone: 'ok', text: 'Your bot was created. Install it on the repositories it should work in; they will appear here by themselves.' });
        else if (created === 'error') setBanner({ tone: 'err', text: params.get('message') ?? 'The code host could not create the bot.' });
        else if (installed) setBanner({ tone: 'ok', text: 'Installed. Repositories appear below and stay up to date automatically.' });
        else if (speaker === 'connected') setBanner({ tone: 'ok', text: 'Account connected. The bot now speaks as that account.' });
        else if (speaker === 'error') setBanner({ tone: 'err', text: params.get('message') ?? 'Could not connect the account.' });
        if (created || installed || speaker) window.history.replaceState(null, '', window.location.pathname);
    }, []);

    if (!mounted || platformsQuery.isLoading) return <div className="grid gap-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-32" /></div>;
    if (platformsQuery.isError) {
        return (
            <Notice tone="err" title="Cannot reach the platforms">
                <span className="block">{platformsQuery.error.message}</span>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void platformsQuery.refetch()}>Retry</Button>
            </Notice>
        );
    }
    const platforms = platformsQuery.data?.platforms ?? [];
    const current = platforms.find((entry) => entry.id === picked) ?? platforms.find((entry) => entry.enabled) ?? platforms[0];

    return (
        <div className="grid gap-6">
            <PageHeader title="Platforms" description="Turn on the platforms you use: GitHub, GitLab, Jira... Several can be on at once; each has its own bot, and you connect them to each other under Links." />
            <PlatformGrid platforms={platforms} selected={current?.id} onSelect={setPicked} canWrite={canWrite} canSwitchOff={isAdmin} switcher={switcher} />
            {current ? (
                current.enabled ? (
                    <PlatformDetail key={current.id} platform={current} canWrite={canWrite} banner={banner ? <Notice tone={banner.tone}>{banner.text}</Notice> : undefined} />
                ) : (
                    <OffPlatform platform={current} canWrite={canWrite} loading={switcher.pending} onEnable={() => switcher.enable(current.id)} />
                )
            ) : (
                <Notice tone="info" title="No platform installed">Add a platform plugin under Integrations.</Notice>
            )}
        </div>
    );
}
