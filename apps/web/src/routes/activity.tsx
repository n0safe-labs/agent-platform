import { createFileRoute } from '@tanstack/react-router';
import { ActivityPage } from '@/components/activity/activity-page';
import { NotificationFeed } from '@/components/activity/notification-feed';

export const Route = createFileRoute('/activity')({
    head: () => ({ meta: [{ title: 'Activity · Agent Platform' }] }),
    component: ActivityRoute,
});

/** The team activity page, then the signed-in person's own persisted inbox. */
function ActivityRoute() {
    return (
        <div className="grid gap-6">
            <ActivityPage />
            <NotificationFeed />
        </div>
    );
}
