import { createFileRoute } from '@tanstack/react-router';
import { ReleaseCenterPage } from '@/components/releases/release-center';

export const Route = createFileRoute('/releases-center')({
    head: () => ({ meta: [{ title: 'Release center · Agent Platform' }] }),
    component: ReleaseCenterPage,
});
