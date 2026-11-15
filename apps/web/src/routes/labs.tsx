import { createFileRoute } from '@tanstack/react-router';
import { LabsHub } from '@/components/labs/hub';

export const Route = createFileRoute('/labs')({
    head: () => ({ meta: [{ title: 'Labs · Agent Platform' }] }),
    component: LabsPage,
});

function LabsPage() {
    return <LabsHub />;
}
