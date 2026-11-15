import { createFileRoute } from '@tanstack/react-router';
import { SearchPage } from '@/components/search/search-page';

type Search = { q?: string };

export const Route = createFileRoute('/search')({
    validateSearch: (search: Record<string, unknown>): Search => ({ q: typeof search.q === 'string' ? search.q.slice(0, 120) : undefined }),
    head: () => ({ meta: [{ title: 'Search · Agent Platform' }] }),
    component: SearchRoute,
});

function SearchRoute() {
    const { q } = Route.useSearch();
    return <SearchPage initialQuery={q ?? ''} />;
}
