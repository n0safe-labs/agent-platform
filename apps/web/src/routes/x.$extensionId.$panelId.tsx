import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice, PageHeader } from '@/components/app/kit';
import { PanelFrame } from '@/components/extensions/panel-frame';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/x/$extensionId/$panelId')({
    head: () => ({ meta: [{ title: 'Extension · Agent Platform' }] }),
    component: ExtensionPanelPage,
});

function ExtensionPanelPage() {
    const { extensionId, panelId } = Route.useParams();
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth(mounted);
    const panels = useQuery({ ...orpc.extensions.panels.queryOptions({ input: {} }), enabled: mounted && isMember });

    if (!mounted || panels.isLoading) return <div className="grid gap-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-[60svh]" /></div>;
    if (panels.isError) return <Notice tone="err" title="Could not load this page">{panels.error.message}</Notice>;
    const panel = panels.data?.panels.find((entry) => entry.extensionId === extensionId && entry.id === panelId);
    if (!panel) {
        return (
            <Notice tone="warn" title="This page is not available">
                The extension may be off, or its permission to add pages may have been withdrawn. <Link to="/extensions" className="underline underline-offset-4">Review extensions →</Link>
            </Notice>
        );
    }
    return (
        <div className="flex min-h-[calc(100svh-8rem)] flex-col gap-2">
            <PageHeader title={panel.title} description={`Provided by the extension ${panel.extensionName}. It runs in a sandbox and cannot act as you.`} />
            <PanelFrame extensionId={extensionId} panelId={panelId} title={`${panel.extensionName}: ${panel.title}`} className="flex-1" />
        </div>
    );
}
