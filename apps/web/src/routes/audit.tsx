import { createFileRoute } from '@tanstack/react-router';
import { AuditWorkspacePage } from '@/components/audit/audit-page';

export const Route = createFileRoute('/audit')({
    head: () => ({ meta: [{ title: 'Audit · Agent Platform' }] }),
    component: AuditWorkspacePage,
});
