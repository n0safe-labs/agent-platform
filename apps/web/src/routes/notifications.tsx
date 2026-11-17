import { createFileRoute } from '@tanstack/react-router';
import { NotificationCentre } from '@/components/notifications/notification-centre';

export const Route = createFileRoute('/notifications')({
    head: () => ({ meta: [{ title: 'Notifications · Agent Platform' }] }),
    component: NotificationsRoute,
});

function NotificationsRoute() {
    return <NotificationCentre />;
}
