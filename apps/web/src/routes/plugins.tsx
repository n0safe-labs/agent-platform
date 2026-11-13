import { useEffect, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { AdminOnly, PageLoading } from '@/components/app/states';
import { IntegrationsHub } from '@/components/platforms/integrations-hub';
import { useAuth } from '@/lib/auth';
import { INTEGRATION_KINDS, type IntegrationKind } from '@/lib/nav';
import type { Category } from '@/lib/integrations';

type Search = { kind?: IntegrationKind };

export const Route = createFileRoute('/plugins')({
    head: () => ({ meta: [{ title: 'Integrations · Agent Platform' }] }),
    // The tab bar picks a category with ?kind=; anything else shows the overview.
    validateSearch: (search: Record<string, unknown>): Search => ({ kind: INTEGRATION_KINDS.find((kind) => kind === search.kind) }),
    component: PluginsPage,
});

function PluginsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin } = useAuth();
    const { kind } = Route.useSearch();
    if (!mounted) return <PageLoading rows={2} />;
    if (!isAdmin) return <AdminOnly>Integrations are configured by administrators.</AdminOnly>;
    return <IntegrationsHub only={kind as Category | undefined} />;
}
