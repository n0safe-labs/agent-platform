/** Decisions for the unified queue: one code path for single rows, the side panel and bulk actions. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Query } from '@tanstack/react-query';
import { client, invalidateRouters } from '@/lib/api';
import { toast } from '@/components/app/kit';
import type { CapabilityDuration } from '@/lib/capabilities';
import type { CapabilityRequestLike, EnvironmentRequestLike, PersonRequestLike, QueueItem, QueueType, RepositoryRequestLike } from './queue';

export interface Decision {
    approve: boolean;
    duration?: CapabilityDuration;
    note?: string;
    remember?: boolean;
    role?: 'viewer' | 'admin';
    environmentId?: string;
}

const PROCEDURE: Record<QueueType, [string, string]> = {
    repository: ['projects', 'listAccessRequests'],
    capability: ['capabilities', 'overview'],
    person: ['auth', 'requestsList'],
    environment: ['environments', 'overview'],
};

const ROUTERS: Record<QueueType, string[]> = {
    repository: ['projects', 'agentJobs'],
    capability: ['capabilities', 'agentJobs'],
    person: ['auth'],
    environment: ['environments'],
};

function predicateFor(type: QueueType) {
    const [root, procedure] = PROCEDURE[type];
    return (query: Query) => {
        const head = query.queryKey[0];
        return Array.isArray(head) && head[0] === root && head[1] === procedure;
    };
}

/** Patch the cached list in place so the row moves at once; the refetch after the call is authoritative. */
function patchCache(type: QueueType, data: unknown, ids: Set<string>, decision: Decision, actor: string, at: string): unknown {
    if (!data || typeof data !== 'object') return data;
    if (type === 'repository') {
        const cache = data as { requests?: RepositoryRequestLike[] };
        if (!Array.isArray(cache.requests)) return data;
        return {
            ...cache,
            requests: cache.requests.map((request) =>
                ids.has(request.id)
                    ? { ...request, status: decision.approve ? 'approved' : 'denied', remember: decision.approve ? Boolean(decision.remember) : request.remember, decidedBy: actor, decidedAt: at }
                    : request,
            ),
        };
    }
    if (type === 'capability') {
        const cache = data as { requests?: CapabilityRequestLike[] };
        if (!Array.isArray(cache.requests)) return data;
        return {
            ...cache,
            requests: cache.requests.map((request) =>
                ids.has(request.id)
                    ? {
                          ...request,
                          status: decision.approve ? 'approved' : 'denied',
                          duration: decision.approve ? (decision.duration ?? 'job') : null,
                          note: decision.note ?? '',
                          decidedBy: actor,
                          decidedAt: at,
                      }
                    : request,
            ),
        };
    }
    if (type === 'person') {
        const cache = data as { requests?: PersonRequestLike[] };
        if (!Array.isArray(cache.requests)) return data;
        return { ...cache, requests: cache.requests.filter((request) => !ids.has(request.id)) };
    }
    const cache = data as { requests?: EnvironmentRequestLike[] };
    if (!Array.isArray(cache.requests)) return data;
    return {
        ...cache,
        requests: cache.requests.map((request) =>
            ids.has(request.id) ? { ...request, status: decision.approve ? 'resolved' : 'declined', resolvedBy: actor } : request,
        ),
    };
}

function decide(item: QueueItem, decision: Decision) {
    const source = item.source;
    switch (source.kind) {
        case 'repository':
            return client.projects.decideAccessRequest({ id: source.request.id, approve: decision.approve, remember: decision.remember ?? false });
        case 'capability':
            return client.capabilities.decide({ id: source.request.id, approve: decision.approve, duration: decision.duration ?? 'job', note: decision.note ?? '' });
        case 'person':
            return decision.approve
                ? client.auth.requestsApprove({ id: source.request.id, role: decision.role ?? 'viewer' })
                : client.auth.requestsDismiss({ id: source.request.id });
        case 'environment':
            return client.environments.resolveRequest({
                id: source.request.id,
                status: decision.approve ? 'resolved' : 'declined',
                ...(decision.environmentId ? { environmentId: decision.environmentId } : {}),
            });
    }
}

export function useQueueActions(actor: string) {
    const queryClient = useQueryClient();
    const [busy, setBusy] = useState<string[]>([]);

    async function run(items: QueueItem[], decision: Decision): Promise<boolean> {
        if (!items.length) return false;
        const type = items[0]!.type;
        const keys = items.map((item) => item.key);
        const ids = new Set(items.map((item) => item.id));
        const predicate = predicateFor(type);
        const snapshots = queryClient.getQueriesData({ predicate });
        const at = new Date().toISOString();

        setBusy(keys);
        queryClient.setQueriesData({ predicate }, (data) => patchCache(type, data, ids, decision, actor, at));

        const results = await Promise.allSettled(items.map((item) => decide(item, decision)));
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failure) {
            for (const [key, data] of snapshots) queryClient.setQueryData(key, data);
            const message = failure.reason instanceof Error ? failure.reason.message : 'The decision could not be saved.';
            toast.error(message);
        } else {
            toast.success(`${decision.approve ? 'Approved' : 'Denied'} ${items.length === 1 ? '1 request' : `${items.length} requests`}`);
        }

        // The server is the source of truth (another administrator may have decided first).
        void invalidateRouters(queryClient, ...ROUTERS[type]);
        setBusy((current) => current.filter((key) => !keys.includes(key)));
        return !failure;
    }

    return { run, busy, anyBusy: busy.length > 0 };
}
