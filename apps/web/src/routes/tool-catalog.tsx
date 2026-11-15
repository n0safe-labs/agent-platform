import { useEffect, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Notice } from '@/components/app/kit';
import { PageLoading } from '@/components/app/states';
import { ToolCatalog } from '@/components/tool-catalog/tool-catalog';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/tool-catalog')({
    head: () => ({ meta: [{ title: 'Tool catalogue · Agent Platform' }] }),
    component: ToolCatalogPage,
});

function ToolCatalogPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    if (!mounted) return <PageLoading rows={3} />;
    if (!isMember) return <Notice tone="warn" title="Sign in to see the tool catalogue">Tools are listed for members of this workspace.</Notice>;
    return <ToolCatalog />;
}
