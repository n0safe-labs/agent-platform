import { useQueries, useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, ArrowRightIcon, GitBranchIcon, LayersIcon, ServerIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

type Kind = 'platform' | 'project' | 'repository';
type Node = { id: string; kind: Kind; label: string; platform: string | null; enabled: boolean };
type Edge = { id: string; from: string; to: string; label: string; capabilities: string[]; enabled: boolean };
type Warning = { linkId: string | null; level: 'broken' | 'warning'; message: string };
type Link = { id: string; name: string; enabled: boolean; sourcePlugin: string | null; sourcePattern: string | null; targetPlugin: string; targetPattern: string; capabilities: string[] };
type Platform = { id: string; name: string; provides: string[]; enabled: boolean };
type Project = { platform: string; scope: string; label?: string };
type Repository = { platform: string; fullName: string };

const glob = (pattern: string, value: string): boolean => {
    if (pattern === '*' || pattern === '') return true;
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${source}$`, 'i').test(value);
};

/**
 * The read-only graph, built from what the dashboard already loads. Broken links are reported instead of drawn: a
 * platform that is missing, a capability the target does not offer, a pattern that matches nothing.
 */
export function linkGraph(input: { platforms: Platform[]; projects: Project[]; repositories: Repository[]; links: Link[] }) {
    const nodes = new Map<string, Node>();
    const warnings: Warning[] = [];
    const edges: Edge[] = [];
    const byId = new Map(input.platforms.map((platform) => [platform.id, platform]));
    for (const platform of input.platforms) nodes.set(`platform:${platform.id}`, { id: `platform:${platform.id}`, kind: 'platform', label: platform.name, platform: platform.id, enabled: platform.enabled });
    for (const project of input.projects) nodes.set(`project:${project.platform}:${project.scope}`, { id: `project:${project.platform}:${project.scope}`, kind: 'project', label: project.label ?? project.scope, platform: project.platform, enabled: byId.get(project.platform)?.enabled ?? false });
    for (const repository of input.repositories) nodes.set(`repository:${repository.platform}:${repository.fullName}`, { id: `repository:${repository.platform}:${repository.fullName}`, kind: 'repository', label: repository.fullName, platform: repository.platform, enabled: byId.get(repository.platform)?.enabled ?? false });

    for (const link of input.links) {
        const name = link.name?.trim() || link.id;
        const target = byId.get(link.targetPlugin);
        const source = link.sourcePlugin ? byId.get(link.sourcePlugin) : null;
        const broken = (message: string) => warnings.push({ linkId: link.id, level: 'broken', message: `${name}: ${message}` });
        if (!target) broken(`the target platform “${link.targetPlugin}” is not installed`);
        if (link.sourcePlugin && !source) broken(`the source platform “${link.sourcePlugin}” is not installed`);
        if (target && link.capabilities.some((capability) => capability.startsWith('code-')) && !target.provides.includes('code-host')) broken(`${target.name} does not host code`);
        if (target && !target.enabled) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: ${target.name} is turned off` });
        if (!link.enabled) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: the link is turned off` });
        if (!target) continue;

        const targets = [
            ...input.projects.filter((project) => project.platform === link.targetPlugin && glob(link.targetPattern, project.scope)).map((project) => `project:${project.platform}:${project.scope}`),
            ...input.repositories.filter((repository) => repository.platform === link.targetPlugin && glob(link.targetPattern, repository.fullName)).map((repository) => `repository:${repository.platform}:${repository.fullName}`),
        ];
        const known = input.projects.some((project) => project.platform === link.targetPlugin) || input.repositories.some((repository) => repository.platform === link.targetPlugin);
        if (link.enabled && known && !targets.length) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: “${link.targetPattern}” matches nothing the bot can see` });
        if (source && link.sourcePattern && input.projects.some((project) => project.platform === source.id) && !input.projects.some((project) => project.platform === source.id && glob(link.sourcePattern!, project.scope))) {
            warnings.push({ linkId: link.id, level: 'warning', message: `${name}: source pattern “${link.sourcePattern}” matches no project` });
        }
        const from = link.sourcePlugin ? `platform:${link.sourcePlugin}` : 'any';
        if (from === 'any') nodes.set('any', { id: 'any', kind: 'platform', label: 'Any source', platform: null, enabled: true });
        if (!targets.length) targets.push(`platform:${link.targetPlugin}`);
        for (const to of targets) edges.push({ id: `link:${link.id}->${to}`, from, to, label: name, capabilities: [...link.capabilities], enabled: link.enabled && target.enabled });
    }
    return { nodes: [...nodes.values()], edges, warnings };
}

const ICON: Record<Kind, typeof ServerIcon> = { platform: ServerIcon, project: LayersIcon, repository: GitBranchIcon };

/** Read-only visual of projects, platforms and repositories and how links join them. Nothing here changes a link. */
export function PlatformLinkGraph({ enabled = true }: { enabled?: boolean }) {
    const links = useQuery({ ...orpc.links.list.queryOptions({ input: {} }), enabled });
    const platforms = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled });
    const codeHosts = (platforms.data?.platforms ?? []).filter((platform) => platform.provides.includes('code-host'));
    const repositories = useQueries({
        queries: codeHosts.map((platform) => ({ ...orpc.codeHost.repositories.queryOptions({ input: { platform: platform.id } }), enabled, staleTime: 60_000 })),
    });
    const ready = links.data && platforms.data && scopes.data;
    const graph = ready
        ? linkGraph({
              platforms: platforms.data.platforms as Platform[],
              projects: (scopes.data.scopes ?? []).map((scope) => ({ platform: scope.platform, scope: scope.id, label: scope.label })),
              repositories: repositories.flatMap((query, index) => (query.data?.repositories ?? []).map((repo) => ({ platform: codeHosts[index]?.id ?? '', fullName: repo.fullName }))),
              links: links.data.links as unknown as Link[],
          })
        : { nodes: [] as Node[], edges: [] as Edge[], warnings: [] as Warning[] };

    return (
        <Card>
            <CardHeader>
                <CardTitle>Link graph</CardTitle>
                <CardDescription>Platforms, the work scopes they expose and the repositories a link can reach. Broken links are listed, never drawn as if they worked.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {!ready ? (
                    <ListSkeleton rows={3} />
                ) : graph.nodes.length ? (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {graph.nodes.map((node) => {
                                const Icon = ICON[node.kind];
                                return (
                                    <div key={node.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                        <Icon className="size-4 text-muted-foreground" />
                                        <span className="truncate">{node.label}</span>
                                        {node.enabled ? null : <Badge variant="secondary">off</Badge>}
                                    </div>
                                );
                            })}
                        </div>
                        {graph.edges.length ? (
                            <div className="grid gap-1 text-xs text-muted-foreground">
                                {graph.edges.map((edge) => (
                                    <div key={edge.id} className="flex flex-wrap items-center gap-1">
                                        <span className="font-mono">{graph.nodes.find((node) => node.id === edge.from)?.label ?? edge.from}</span>
                                        <ArrowRightIcon className="size-3" />
                                        <span className="font-mono">{graph.nodes.find((node) => node.id === edge.to)?.label ?? edge.to}</span>
                                        <span>· {edge.capabilities.join(', ')}</span>
                                        {edge.enabled ? null : <Badge variant="secondary">inert</Badge>}
                                    </div>
                                ))}
                            </div>
                        ) : null}
                    </>
                ) : (
                    <EmptyState title="Nothing to draw yet">Connect a platform and add a link; the graph shows what it allows.</EmptyState>
                )}
                {graph.warnings.length ? (
                    <div className="grid gap-2">
                        {graph.warnings.map((warning, index) => (
                            <Notice key={`${warning.linkId}:${index}`} tone={warning.level === 'broken' ? 'err' : 'warn'} title={warning.level === 'broken' ? 'Broken link' : 'Link does nothing'}>
                                <span className="inline-flex items-center gap-1"><AlertTriangleIcon className="size-3" />{warning.message}</span>
                            </Notice>
                        ))}
                    </div>
                ) : null}
                {links.isError ? <Notice tone="warn" title="Could not load links">{links.error.message}</Notice> : null}
            </CardContent>
        </Card>
    );
}
