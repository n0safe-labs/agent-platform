import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCwIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/**
 * Whether the project's learned repository profile is behind HEAD, with a one-click refresh (the same
 * `refresh_knowledge` action the Projects page uses). Renders nothing when the profile is fresh or cannot be compared.
 */
export function KnowledgeFreshnessBadge({ scope }: { scope: string }) {
    const queryClient = useQueryClient();
    const freshness = useQuery({
        ...orpc.knowledge.freshness.queryOptions({ input: { project: scope } }),
        enabled: Boolean(scope),
        staleTime: 60_000,
    });
    const refresh = useMutation(
        orpc.actions.run.mutationOptions({
            onSuccess: () => {
                toast.success('Knowledge refresh started');
                void invalidateRouters(queryClient, 'knowledge', 'actions');
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const value = freshness.data;
    if (!value || value.status !== 'stale') return null;
    const behind = value.commitsBehind === null ? 'older than the recent history' : `${value.commitsBehind} commit${value.commitsBehind === 1 ? '' : 's'} behind HEAD`;

    return (
        <span className="inline-flex flex-wrap items-center gap-2">
            <Badge variant="destructive" title={value.learnedAt ? `Last learned ${relativeTime(value.learnedAt)}` : undefined}>
                knowledge stale · {behind}
            </Badge>
            <Button size="sm" variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate({ action: 'refresh_knowledge', project: scope })}>
                <RefreshCwIcon />Refresh now
            </Button>
        </span>
    );
}
