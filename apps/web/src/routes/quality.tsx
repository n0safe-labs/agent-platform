import { createFileRoute } from '@tanstack/react-router';
import { QualityConsole } from '@/components/quality/console';

export const Route = createFileRoute('/quality')({
    head: () => ({ meta: [{ title: 'Quality · Agent Platform' }] }),
    component: QualityPage,
});

function QualityPage() {
    return <QualityConsole />;
}
