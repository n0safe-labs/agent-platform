import { SetMetadata } from '@nestjs/common';
import type { Role } from './principal';

export const PUBLIC_KEY = 'auth:public';
export const ROLE_KEY = 'auth:role';
export const VIEWER_WRITE_KEY = 'auth:viewer-write';

/** No authentication required (health, webhooks, OAuth endpoints). Everything else is private by default. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Restrict a route or controller to a role. */
export const RequireRole = (role: Role) => SetMetadata(ROLE_KEY, role);
/** Allow any signed-in user to call a non-GET route (e.g. logout). */
export const AllowViewerWrite = () => SetMetadata(VIEWER_WRITE_KEY, true);
