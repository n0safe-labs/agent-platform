import { createFileRoute } from '@tanstack/react-router';
import { ComparePage, type CompareSelection } from '@/components/job/compare/compare-page';

export const Route = createFileRoute('/job-compare')({
    validateSearch: (search: Record<string, unknown>): CompareSelection => ({
        left: typeof search.left === 'string' ? search.left : undefined,
        right: typeof search.right === 'string' ? search.right : undefined,
    }),
    head: () => ({ meta: [{ title: 'Compare jobs · Agent Platform' }] }),
    component: CompareRoute,
});

function CompareRoute() {
    const { left, right } = Route.useSearch();
    const navigate = Route.useNavigate();
    // Search-only navigation stays on this route; the URL is the source of truth so comparisons can be shared.
    return <ComparePage left={left} right={right} onSelect={(next) => void navigate({ search: next, replace: true })} />;
}
