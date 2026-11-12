import { Navigate, createFileRoute } from '@tanstack/react-router';

/** Old bookmark: settings were split into Bot, Repositories and Access. */
export const Route = createFileRoute('/settings')({
    component: () => <Navigate to="/bot" />,
});
