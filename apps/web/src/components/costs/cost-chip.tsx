import { useQuery } from '@tanstack/react-query';
import { CoinsIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const money = (value: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 4 : 2 }).format(value);

/** The cost recorded from the job's own usage events (not an estimate from the transcript): the authoritative number. */
export function CostChip({ jobId }: { jobId: string }) {
    const { isMember } = useAuth();
    const cost = useQuery({ ...orpc.costs.job.queryOptions({ input: { jobId } }), enabled: isMember, staleTime: 60_000 });
    if (!cost.data) return null;
    const detail = `${cost.data.provider} ${cost.data.model} · ${cost.data.calls} model call${cost.data.calls === 1 ? '' : 's'} · ${cost.data.inputTokens.toLocaleString('en')} in / ${cost.data.outputTokens.toLocaleString('en')} out`;
    if (!cost.data.priced || cost.data.costUsd === null) {
        return (
            <Badge variant="outline" className="gap-1 font-normal" title={`${detail} · no price configured for this model`}>
                <CoinsIcon className="size-3" aria-hidden="true" />Cost unpriced
            </Badge>
        );
    }
    return (
        <Badge variant="outline" className="gap-1 font-normal" title={`${detail} · recorded from usage and configured prices`}>
            <CoinsIcon className="size-3" aria-hidden="true" />{money(cost.data.costUsd)}
        </Badge>
    );
}
