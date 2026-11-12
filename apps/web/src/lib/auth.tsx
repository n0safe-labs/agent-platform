import { useQuery } from '@tanstack/react-query';
import { fetchAuthStatus, type AuthStatus } from './api';

export const AUTH_STATUS_KEY = ['auth', 'status'] as const;

/** Current session. `canWrite` is false for read-only viewers. */
export function useAuth(enabled = true): {
    status: AuthStatus | undefined;
    isLoading: boolean;
    error: Error | null;
    canWrite: boolean;
    isAdmin: boolean;
    /** True only for a full user session (not the first-run setup session, which may only create the bot). */
    isMember: boolean;
    refetch: () => void;
} {
    const query = useQuery({ queryKey: AUTH_STATUS_KEY, queryFn: fetchAuthStatus, enabled, retry: 1, refetchOnWindowFocus: true });
    const role = query.data?.user?.role;
    const member = query.data?.user?.kind === 'user' || query.data?.user?.kind === 'api-token';
    return {
        status: query.data,
        isLoading: query.isLoading,
        error: query.error,
        canWrite: role === 'admin',
        // The first-run setup session carries the admin role but is NOT an administrator of the dashboard.
        isAdmin: role === 'admin' && member,
        isMember: member,
        refetch: () => void query.refetch(),
    };
}
