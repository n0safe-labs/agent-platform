import { useEffect, useState } from 'react';
import { Link, createFileRoute } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { PageHeader, Notice } from '@/components/app/kit';
import { Changesets, DeliveryNotice, Previews, ReleaseReadiness, Rollbacks, SecurityFixes } from '@/components/delivery/sections';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/delivery')({
    head: () => ({ meta: [{ title: 'Delivery · Agent Platform' }] }),
    component: DeliveryPage,
});

function DeliveryPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;

    return (
        <div className="space-y-6">
            <PageHeader
                title="Delivery"
                description="Fix what a security alert found, decide whether a release may go, test a pull request on its preview, prove a rollback works, and change several repositories at once. Every action becomes an ordinary agent job or a record of what was observed."
                actions={
                    <Button variant="outline" asChild>
                        <Link to="/releases-center">Releases center</Link>
                    </Button>
                }
            />
            {ready ? (
                <>
                    <DeliveryNotice />
                    <SecurityFixes />
                    <ReleaseReadiness />
                    <Previews />
                    <Rollbacks />
                    <Changesets />
                </>
            ) : (
                <Notice tone="info" title="Sign in to see delivery work">Members can read reports and start jobs; viewers stay read-only.</Notice>
            )}
        </div>
    );
}
