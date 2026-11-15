/** Reads and writes the versioned documents the studio is built on, with one cache entry per kind and scope. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DocumentView } from '@agent-platform/api-contracts';
import { invalidateRouters, orpc } from '@/lib/api';
import type { StudioKind } from '@/lib/studio';

export type { DocumentView };

export interface DocumentAddress {
    kind: StudioKind;
    scope: string;
    key: string;
}

/** The current version of every document of one kind in one scope. */
export function useDocuments(kind: StudioKind, scope: string) {
    return useQuery(orpc.documents.list.queryOptions({ input: { kind, scope } }));
}

/** Every immutable version of one document, newest first (the API already orders them). */
export function useDocumentVersions(address: DocumentAddress | null) {
    return useQuery({
        ...orpc.documents.versions.queryOptions({ input: address ?? { kind: 'harness', scope: 'global', key: 'placeholder' } }),
        enabled: address !== null,
    });
}

/** Put and remove, both of which change every list; one invalidation covers the open studio. */
export function useDocumentActions() {
    const queryClient = useQueryClient();
    const refresh = () => void invalidateRouters(queryClient, 'documents');
    return {
        put: useMutation(orpc.documents.put.mutationOptions({ onSettled: refresh })),
        remove: useMutation(orpc.documents.remove.mutationOptions({ onSettled: refresh })),
    };
}
