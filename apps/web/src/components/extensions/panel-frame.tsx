import { useQuery } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Ask the API for the address of an extension's page. The address is short-lived and signed by the server, so it is
 * requested again on every visit; the session cookie authenticates this call the way it does every other.
 * Body: `{}` for a dashboard page, `{ jobId }` for a page shown on a job. Response: `{ url }`.
 */
async function requestFrameUrl(extensionId: string, panelId: string, jobId?: string): Promise<string> {
    const response = await fetch(`${apiBaseUrl}/extensions/${encodeURIComponent(extensionId)}/panels/${encodeURIComponent(panelId)}/frame-url`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(jobId ? { jobId } : {}),
    });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `The page could not be opened (${response.status})`);
    }
    const body = (await response.json()) as { url?: unknown };
    if (typeof body.url !== 'string' || !body.url) throw new Error('The server did not return an address for this page');
    return body.url;
}

/**
 * An extension's page in a sandbox: scripts may run, but the frame has no access to this dashboard, its cookies or its
 * storage (no `allow-same-origin`), so an extension cannot act as the signed-in person.
 */
export function PanelFrame({ extensionId, panelId, title, jobId, className }: { extensionId: string; panelId: string; title: string; jobId?: string; className?: string }) {
    const frame = useQuery({
        queryKey: ['extension-frame', extensionId, panelId, jobId ?? null],
        queryFn: () => requestFrameUrl(extensionId, panelId, jobId),
        // The address expires: never reuse an old one.
        staleTime: 0,
        gcTime: 0,
        refetchOnWindowFocus: false,
    });

    if (frame.isLoading) return <Skeleton className={cn('h-[60svh] w-full', className)} />;
    if (frame.isError) {
        return (
            <Notice tone="err" title="This page could not be opened">
                {frame.error.message}
                <Button size="sm" variant="outline" className="ml-3" onClick={() => void frame.refetch()}>Retry</Button>
            </Notice>
        );
    }
    return (
        <div className={cn('relative', className)}>
            <Button size="icon-sm" variant="ghost" className="absolute top-1 right-1 z-10" onClick={() => void frame.refetch()} aria-label="Reload this page" title="Reload">
                <RefreshCwIcon className={cn(frame.isFetching && 'animate-spin')} />
            </Button>
            <iframe
                title={title}
                src={frame.data}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                className="h-full min-h-[60svh] w-full rounded-lg border bg-background"
            />
        </div>
    );
}
