import { createFileRoute } from '@tanstack/react-router';
import { AgentDocsPage } from '@/components/agent-docs/agent-docs-page';

export const Route = createFileRoute('/agent-docs')({
    head: () => ({ meta: [{ title: 'Agent documentation · Agent Platform' }] }),
    component: AgentDocsPage,
});
