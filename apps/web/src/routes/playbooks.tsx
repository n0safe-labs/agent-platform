import { useEffect, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Notice } from '@/components/app/kit';
import { PageLoading } from '@/components/app/states';
import { PlatformStudio } from '@/components/studio/studio';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/playbooks')({
    head: () => ({ meta: [{ title: 'Platform Studio · Agent Platform' }] }),
    component: PlaybooksPage,
});

function PlaybooksPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember, canWrite } = useAuth();
    if (!mounted) return <PageLoading rows={3} />;
    if (!isMember) return <Notice tone="warn" title="Sign in to use the studio">Playbooks and platform definitions are available to members of this workspace.</Notice>;
    return <PlatformStudio canWrite={canWrite} />;
}
