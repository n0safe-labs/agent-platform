import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { BellIcon, EyeIcon, GitPullRequestDraftIcon, ListTreeIcon, PinIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { orpc } from '@/lib/api';

type Outputs = InferContractRouterOutputs<AppContract>;
export type PlatformLink = Outputs['links']['list']['links'][number];
export type Capability = PlatformLink['capabilities'][number];
export type Reachable = Outputs['links']['reachable']['targets'][number];

export const CAPABILITIES: Array<{ id: Capability; label: string; Icon: ComponentType<{ className?: string }>; hint: string }> = [
    { id: 'code-read', label: 'Read code', Icon: EyeIcon, hint: 'The agent may look at the target repositories for context. Never changes them.' },
    { id: 'code-write', label: 'Write code', Icon: GitPullRequestDraftIcon, hint: 'Pre-approved write: the agent\'s changes become their own draft pull/merge request there, never merged.' },
    { id: 'sub-issues', label: 'Sub-issues', Icon: ListTreeIcon, hint: 'The agent may create sub-issues there, each handled by its own agent.' },
    { id: 'notify', label: 'Notify', Icon: BellIcon, hint: 'The progress of those sub-tasks may appear on the parent\'s thread.' },
    { id: 'pick', label: 'Pickers', Icon: PinIcon, hint: 'The target shows up in the dashboard\'s pickers for this source, and the agent may read its tickets when it asks for context.' },
];

export function CapabilityBadges({ value }: { value: Capability[] }) {
    return (
        <div className="flex flex-wrap gap-1">
            {CAPABILITIES.filter((cap) => value.includes(cap.id)).map(({ id, label, Icon }) => (
                <Badge key={id} variant="secondary" className="gap-1 font-normal"><Icon className="size-3" />{label}</Badge>
            ))}
        </div>
    );
}

/** What a project reaches through links for one capability (or all). Empty while the scope is unknown. */
export function useReachable(sourcePlugin: string, sourceScope: string, capability?: Capability) {
    const query = useQuery({ ...orpc.links.reachable.queryOptions({ input: { sourcePlugin, sourceScope, capability } }), enabled: Boolean(sourcePlugin && sourceScope) });
    return { ...query, targets: query.data?.targets ?? [] };
}

/** Read-only list of reachable targets, each with the link that grants it. */
export function ReachableList({ targets, showCapabilities }: { targets: Reachable[]; showCapabilities?: boolean }) {
    return (
        <ul className="grid gap-1.5 text-sm">
            {targets.map((target) => (
                <li key={`${target.platform}\u0000${target.scope}`} className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{target.platformName}</Badge>
                    <span className="font-medium">{target.scope}</span>
                    <Badge variant="secondary" className="font-normal">{target.kind}</Badge>
                    {showCapabilities ? <CapabilityBadges value={target.capabilities} /> : null}
                    <span className="text-xs text-muted-foreground">via {target.via.join(', ')}</span>
                </li>
            ))}
        </ul>
    );
}

export function LinksPageLink() {
    return <Link to="/links" className="underline">Platform links</Link>;
}
