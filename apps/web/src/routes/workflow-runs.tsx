import { createFileRoute } from '@tanstack/react-router';
import { WorkflowRunsPage } from '@/components/workflow-runs/workflow-runs-page';

export const Route = createFileRoute('/workflow-runs')({
    head: () => ({ meta: [{ title: 'Workflow runs · Agent Platform' }] }),
    component: WorkflowRunsPage,
});
