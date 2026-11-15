import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShieldCheckIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ListSkeleton, Notice, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { RBAC_ACTIONS, buildRbacMatrix, type RbacCell, type RbacInput } from '@/lib/governance';

const CELL_LABEL: Record<RbacCell['state'], string> = {
    allowed: 'Yes',
    denied: 'No',
    partial: 'Partial',
    'n/a': '—',
};

const CELL_TONE: Record<RbacCell['state'], 'ok' | 'err' | 'warn' | 'plain'> = {
    allowed: 'ok',
    denied: 'err',
    partial: 'warn',
    'n/a': 'plain',
};

const GAP_TONE = { high: 'err', medium: 'warn', low: 'info' } as const;

export function RbacMatrixPanel({ isAdmin }: { isAdmin: boolean }) {
    const users = useQuery({ ...orpc.auth.usersList.queryOptions({ input: {} }), enabled: isAdmin });
    const tokens = useQuery({ ...orpc.auth.tokensList.queryOptions({ input: {} }), enabled: isAdmin });
    const repoConfigs = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: isAdmin });
    const policyProjects = useQuery({ ...orpc.policies.projects.queryOptions({ input: {} }), enabled: isAdmin });
    const projectRepositories = useQuery({ ...orpc.projects.listRepositories.queryOptions({ input: {} }), enabled: isAdmin });
    const mcp = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled: isAdmin });
    const extensions = useQuery({ ...orpc.extensions.overview.queryOptions({ input: {} }), enabled: isAdmin });

    const loading = [users, tokens, repoConfigs, policyProjects, projectRepositories, mcp, extensions].some((query) => query.isLoading);

    const input = useMemo<RbacInput>(() => ({
        users: (users.data?.users ?? []).map((user) => ({ login: user.login, role: user.role, disabled: user.disabled })),
        tokens: (tokens.data?.tokens ?? []).map((token) => ({ name: token.name, role: token.role, revokedAt: token.revokedAt, expiresAt: token.expiresAt })),
        repoConfigs: (repoConfigs.data?.repositories ?? []).map((config) => ({
            repositoryFullName: config.repositoryFullName,
            enabled: config.enabled,
            roles: config.roles,
            mcpServers: config.mcpServers,
        })),
        projectRepositories: (projectRepositories.data?.repositories ?? []).map((repository) => ({
            repository: repository.repository,
            access: repository.access,
            purpose: repository.purpose,
            sourceScope: repository.sourceScope,
        })),
        policyProjects: (policyProjects.data?.projects ?? []).map((project) => ({
            title: project.title,
            policy: project.policy ? { enabled: project.policy.enabled, overrides: { roles: project.policy.overrides.roles } } : null,
        })),
        mcpServers: (mcp.data?.servers ?? []).map((server) => ({ name: server.name, enabled: server.enabled, tokenSet: server.tokenSet })),
        extensions: (extensions.data?.extensions ?? []).map((extension) => ({
            name: extension.name,
            enabled: extension.enabled,
            granted: extension.granted,
            requested: extension.requested,
            network: extension.network,
            tools: extension.tools.map((tool) => ({ name: tool.name, readOnly: tool.readOnly })),
            access: {
                roles: extension.access.roles,
                projects: extension.access.projects,
                allProjects: extension.access.allProjects,
                disabledTools: extension.access.disabledTools,
            },
        })),
    }), [users.data, tokens.data, repoConfigs.data, policyProjects.data, projectRepositories.data, mcp.data, extensions.data]);

    const matrix = useMemo(() => buildRbacMatrix(input), [input]);

    if (!isAdmin) {
        return (
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><ShieldCheckIcon className="size-4" /> Access matrix</CardTitle>
                    <CardDescription>Who can do what across people, tokens, agent roles, projects, tools and MCP servers.</CardDescription>
                </CardHeader>
                <CardContent><Notice tone="info">The matrix reads user, token and project inventories, which administrators only can see.</Notice></CardContent>
            </Card>
        );
    }

    const configs = repoConfigs.data?.repositories ?? [];
    const servers = mcp.data?.servers ?? [];
    const extensionList = extensions.data?.extensions ?? [];

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheckIcon className="size-4" /> Access matrix</CardTitle>
                <CardDescription>
                    Derived from the live auth roles, project policies, repository grants, MCP servers and extension access. The server still enforces the
                    decision; this page only shows what the records imply.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-6">
                {loading ? <ListSkeleton rows={4} /> : null}
                {policyProjects.data && !policyProjects.data.supported ? <Notice tone="info">{policyProjects.data.hint ?? 'This code host does not expose projects.'}</Notice> : null}

                <div className="overflow-x-auto rounded-lg border">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="sticky left-0 z-10 bg-background">Principal</TableHead>
                                {RBAC_ACTIONS.map((action) => <TableHead key={action.id} className="whitespace-nowrap text-xs">{action.label}</TableHead>)}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {matrix.rows.map((row) => (
                                <TableRow key={row.id}>
                                    <TableCell className="sticky left-0 z-10 bg-background">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-medium">{row.label}</span>
                                            <Badge variant="secondary">{row.kind}</Badge>
                                            <span className="text-xs text-muted-foreground">{row.role}</span>
                                        </div>
                                    </TableCell>
                                    {RBAC_ACTIONS.map((action) => {
                                        const cell = row.cells[action.id];
                                        return (
                                            <TableCell key={action.id} title={cell.detail} className="whitespace-nowrap">
                                                <StatusBadge tone={CELL_TONE[cell.state]}>{CELL_LABEL[cell.state]}</StatusBadge>
                                            </TableCell>
                                        );
                                    })}
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>

                <div className="grid gap-3">
                    <h3 className="text-sm font-medium">Gaps these records already show</h3>
                    {!matrix.gaps.length ? <p className="text-sm text-muted-foreground">No obvious gap in the records. That is not an audit of the running server.</p> : (
                        <ul className="grid gap-2">
                            {matrix.gaps.map((gap) => (
                                <li key={`${gap.title}:${gap.detail}`} className="grid gap-0.5 rounded-md border p-3">
                                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                                        <StatusBadge tone={GAP_TONE[gap.severity]}>{gap.severity}</StatusBadge>
                                        {gap.title}
                                    </span>
                                    <span className="text-xs text-muted-foreground">{gap.detail}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                    <div className="grid gap-2">
                        <h3 className="text-sm font-medium">MCP servers</h3>
                        {!servers.length ? <p className="text-sm text-muted-foreground">No MCP server registered.</p> : (
                            <div className="overflow-x-auto rounded-lg border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Server</TableHead><TableHead>Enabled</TableHead><TableHead>Token</TableHead><TableHead>Project opt-ins</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {servers.map((server) => {
                                            const optedIn = configs.filter((config) => config.mcpServers[server.name]?.enabled === true).length;
                                            return (
                                                <TableRow key={server.id}>
                                                    <TableCell className="font-mono text-xs">{server.name}</TableCell>
                                                    <TableCell><StatusBadge tone={server.enabled ? 'ok' : 'plain'}>{server.enabled ? 'on' : 'off'}</StatusBadge></TableCell>
                                                    <TableCell><StatusBadge tone={server.tokenSet ? 'ok' : 'warn'}>{server.tokenSet ? 'set' : 'none'}</StatusBadge></TableCell>
                                                    <TableCell className="text-xs text-muted-foreground">{optedIn ? `${optedIn} explicitly on` : 'global default'}</TableCell>
                                                </TableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </div>

                    <div className="grid gap-2">
                        <h3 className="text-sm font-medium">Extension tools</h3>
                        {!extensionList.some((extension) => extension.tools.length) ? <p className="text-sm text-muted-foreground">No extension exposes tools.</p> : (
                            <div className="overflow-x-auto rounded-lg border">
                                <Table>
                                    <TableHeader><TableRow><TableHead>Tool</TableHead><TableHead>Extension</TableHead><TableHead>Access</TableHead></TableRow></TableHeader>
                                    <TableBody>
                                        {extensionList.flatMap((extension) => extension.tools.map((tool) => {
                                            const disabled = extension.access.disabledTools.includes(tool.name);
                                            const roles = extension.access.roles.length ? extension.access.roles.join(', ') : extension.access.allProjects ? 'all roles' : 'nobody';
                                            return (
                                                <TableRow key={`${extension.id}:${tool.name}`}>
                                                    <TableCell>
                                                        <span className="font-mono text-xs">{tool.name}</span>
                                                        {tool.readOnly ? <Badge variant="secondary" className="ml-2">read-only</Badge> : null}
                                                    </TableCell>
                                                    <TableCell className="text-xs">{extension.name}</TableCell>
                                                    <TableCell>
                                                        <StatusBadge tone={disabled ? 'plain' : extension.granted.includes('tools') ? 'ok' : 'warn'}>
                                                            {disabled ? 'disabled' : extension.granted.includes('tools') ? roles : 'permission missing'}
                                                        </StatusBadge>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        }))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}
