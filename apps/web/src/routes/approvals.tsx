import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/app/kit';
import { ActionCenter } from '@/components/approvals/action-center';
import { WorkflowApprovals } from '@/components/approvals/workflow-approvals';

export const Route = createFileRoute('/approvals')({
    head: () => ({ meta: [{ title: 'Inbox · Agent Platform' }] }),
    component: ApprovalsPage,
});

function ApprovalsPage() {
    return (
        <div>
            <PageHeader
                title="Inbox"
                description="Everything waiting for a decision in one queue: repositories agents asked for, capabilities, environment requests and people asking to sign in. Nothing is granted until someone decides."
            />
            <WorkflowApprovals />
            <ActionCenter />
        </div>
    );
}
