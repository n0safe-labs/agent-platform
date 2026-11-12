import { useQuery } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { orpc } from '@/lib/api';

type Outputs = InferContractRouterOutputs<AppContract>;
export type ScopedSetting = Outputs['scopes']['list']['scopes'][number];
export type Overrides = ScopedSetting['overrides'];
export type Dimension = Outputs['scopes']['dimensions']['platforms'][number]['dimensions'][number];
export type PlatformDimensions = Outputs['scopes']['dimensions']['platforms'][number];

/** "any platform" is the empty platform id: older settings and settings that apply wherever the dimension exists. */
export const ANY_PLATFORM = '';
export const CODE_REPOSITORY = 'repository';

/** One choice of what a setting applies to, as a single value: `platform|dimension` (the platform is empty for any). */
export const targetKey = (platform: string | null, dimension: string) => `${platform ?? ANY_PLATFORM}|${dimension}`;
export const parseTarget = (key: string): { platform: string; dimension: string } => {
    const cut = key.indexOf('|');
    return { platform: key.slice(0, cut), dimension: key.slice(cut + 1) };
};

/**
 * What the enabled platforms say work can be grouped by, in their own words: Jira has boards and epics, GitHub has
 * organizations and Projects boards, GitLab has groups. Settings are scoped to one of those, so the editor offers exactly
 * what exists and never a "board" for a platform without boards.
 */
export function useDimensions() {
    const query = useQuery({ ...orpc.scopes.dimensions.queryOptions({ input: {} }), staleTime: 60_000 });
    const platforms = query.data?.platforms ?? [];
    const code = query.data?.code;

    const options = [
        ...platforms.flatMap((platform) => platform.dimensions.map((dimension) => ({ value: targetKey(platform.id, dimension.id), label: `${platform.name} · ${dimension.label}`, platform: platform.id, dimension }))),
        ...(code ? [{ value: targetKey(ANY_PLATFORM, CODE_REPOSITORY), label: code.label, platform: ANY_PLATFORM, dimension: code }] : []),
    ];

    /** The words for a stored setting; an older one with no platform, or a platform that is off now, still reads sensibly. */
    const describe = (platform: string | null, dimension: string): { platform: string; label: string; hint: string; example: string } => {
        const found = options.find((option) => option.value === targetKey(platform, dimension));
        if (found) return { platform: platform ? (platforms.find((entry) => entry.id === platform)?.name ?? platform) : 'Any platform', label: found.dimension.label, hint: found.dimension.hint, example: found.dimension.example };
        const anywhere = options.find((option) => option.dimension.id === dimension);
        const platformName = platform ? (platforms.find((entry) => entry.id === platform)?.name ?? platform) : 'Any platform';
        return { platform: platformName, label: anywhere?.dimension.label ?? dimension, hint: anywhere?.dimension.hint ?? '', example: anywhere?.dimension.example ?? '' };
    };

    return { ...query, platforms, code, options, describe };
}

/** The values a platform knows for a dimension, for a picker. `scope` narrows it to one project where that matters. */
export function useDimensionValues(platform: string, dimension: string, scope?: string) {
    const query = useQuery({ ...orpc.scopes.values.queryOptions({ input: { platform, dimension, ...(scope ? { scope } : {}) } }), enabled: Boolean(dimension), staleTime: 30_000 });
    return (query.data?.values ?? []).map((entry) => ({ value: entry.value, ...(entry.label && entry.label !== entry.value ? { label: entry.label } : {}) }));
}

/** What one scope changes, as short badges. */
export function OverrideBadges({ value }: { value: Overrides }) {
    const flag = (label: string, on: boolean | undefined) => (on === undefined ? null : `${label}: ${on ? 'on' : 'off'}`);
    const parts = [
        value.autonomy ? `Autonomy: ${value.autonomy}` : null,
        flag('PR', value.publishDraftPr),
        flag('Access requests', value.allowAccessRequests),
        flag('Follow-up issues', value.createIssues),
        flag('Sub-agents', value.createSubAgents),
        value.toolPreset ? `Tools: ${value.toolPreset}` : null,
        value.effort ? `Effort: ${value.effort}` : null,
        value.maxSteps !== undefined ? `Steps: ${value.maxSteps}` : null,
        value.maxSubAgents !== undefined ? `Max sub-agents: ${value.maxSubAgents}` : null,
        value.harness ? `Harness: ${value.harness}` : null,
        value.instructions ? 'Instructions' : null,
        value.allowedPaths?.length ? `${value.allowedPaths.length} allowed path(s)` : null,
        value.blockedPaths?.length ? `${value.blockedPaths.length} blocked path(s)` : null,
    ].filter((part): part is string => Boolean(part));
    if (!parts.length) return <span className="text-xs text-muted-foreground">Nothing changed</span>;
    return (
        <div className="flex flex-wrap gap-1">
            {parts.map((part) => <Badge key={part} variant="secondary" className="font-normal">{part}</Badge>)}
        </div>
    );
}
