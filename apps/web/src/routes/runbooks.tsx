import { createFileRoute } from '@tanstack/react-router';
import { RunbooksPage } from '@/components/runbooks/runbooks-page';

export const Route = createFileRoute('/runbooks')({
    head: () => ({ meta: [{ title: 'Runbooks · Agent Platform' }] }),
    component: RunbooksPage,
});
