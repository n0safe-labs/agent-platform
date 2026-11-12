import { useQueries, useQuery } from '@tanstack/react-query';
import { orpc } from '@/lib/api';

/**
 * What the platforms already know, offered to pickers so people choose names instead of typing them. Both hooks are
 * quiet when a platform is down or not connected: a picker with no suggestions still accepts a typed value.
 */

/** Projects and repositories work can come from, optionally only on one platform. */
export function useProjectSuggestions(platform?: string): string[] {
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    return [...new Set((scopes.data?.scopes ?? []).filter((scope) => !platform || scope.platform === platform).map((scope) => scope.id))].sort((a, b) => a.localeCompare(b));
}

/** Code repositories, on one code platform or on every enabled one. */
export function useRepositorySuggestions(codePlatform?: string): string[] {
    const platforms = useQuery(orpc.codeHost.platforms.queryOptions({ input: {} }));
    const ids = codePlatform ? [codePlatform] : (platforms.data?.platforms ?? []).filter((entry) => entry.provides.includes('code-host') && entry.enabled && entry.configured).map((entry) => entry.id);
    const lists = useQueries({ queries: ids.map((platform) => orpc.codeHost.repositories.queryOptions({ input: { platform } })) });
    return [...new Set(lists.flatMap((query) => (query.data?.repositories ?? []).map((repo) => repo.fullName)))].sort((a, b) => a.localeCompare(b));
}
