import { createFileRoute } from '@tanstack/react-router';
import { TimeTravelPage } from '@/components/time-travel/debugger';

export const Route = createFileRoute('/time-travel')({
    validateSearch: (search: Record<string, unknown>) => ({ jobId: typeof search.jobId === 'string' ? search.jobId : undefined }),
    head: () => ({ meta: [{ title: 'Time travel · Agent Platform' }] }),
    component: TimeTravelRoute,
});

function TimeTravelRoute() {
    const { jobId } = Route.useSearch();
    return <TimeTravelPage initialJobId={jobId} />;
}
