import { createFileRoute } from '@tanstack/react-router';
import { ReleaseCenterPage } from '@/components/releases/release-center';

export const Route = createFileRoute('/releases-center')({
    head: () => ({ meta: [{ title: 'Release center · Agent Platform' }] }),
    // The selected train is in the address, so a board card can link straight to it.
    validateSearch: (search: Record<string, unknown>): { train?: string } => ({
        ...(typeof search.train === 'string' && search.train ? { train: search.train.slice(0, 400) } : {}),
    }),
    component: ReleaseCenterPage,
});
