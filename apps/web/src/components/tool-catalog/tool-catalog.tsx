import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeftIcon, CheckIcon, DownloadIcon, SearchIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, ListSkeleton, Notice, PageHeader, SelectField, StatusBadge, TextField } from '@/components/app/kit';
import type { CatalogTool } from '@agent-platform/api-contracts';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { downloadText } from '@/lib/studio';
import { cn } from '@/lib/utils';
import { roleMatrix, toolCatalogCsv } from './catalog-export';

const ROLES = [
    { value: 'issue_solver', label: 'Issue solver' },
    { value: 'code_reviewer', label: 'Code reviewer' },
    { value: 'issue_triage', label: 'Issue triage' },
    { value: 'qa_tester', label: 'QA tester' },
    { value: 'investigator', label: 'Investigator' },
] as const;

const ACCESS_TONE: Record<CatalogTool['access'], 'plain' | 'warn' | 'info'> = {
    read: 'plain',
    write: 'warn',
    shell: 'warn',
    network: 'info',
    platform: 'info',
};

const APPROVAL_LABEL: Record<NonNullable<CatalogTool['approval']>, string> = {
    free: 'No approval',
    approval: 'Needs approval',
    sometimes: 'Sometimes approval',
};

type ApprovalFilter = '' | NonNullable<CatalogTool['approval']> | 'none';

const ROLE_VALUES = ROLES.map((entry) => entry.value);

/** Read-only: the catalogue is the server's list of what a job of a role can be offered, nothing is enabled or run here. */
export function ToolCatalog() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;
    const [role, setRole] = useState<string>('');
    const [view, setView] = useState<'table' | 'matrix'>('table');
    const [search, setSearch] = useState('');
    const [source, setSource] = useState<'' | CatalogTool['source']>('');
    const [access, setAccess] = useState<'' | CatalogTool['access']>('');
    const [approval, setApproval] = useState<ApprovalFilter>('');
    const [availability, setAvailability] = useState<'' | 'yes' | 'no'>('');

    const list = useQuery({
        ...orpc.toolCatalog.list.queryOptions({ input: role ? { role: role as (typeof ROLES)[number]['value'] } : {} }),
        enabled: ready,
    });

    const tools = list.data?.tools ?? [];
    const shown = useMemo(() => {
        const words = search.trim().toLowerCase();
        return tools.filter(
            (tool) =>
                (!words || `${tool.id} ${tool.name} ${tool.description}`.toLowerCase().includes(words)) &&
                (!source || tool.source === source) &&
                (!access || tool.access === access) &&
                (!approval || (tool.approval ?? 'none') === approval) &&
                (!availability || (availability === 'yes') === tool.available),
        );
    }, [tools, search, source, access, approval, availability]);
    const matrix = useMemo(() => roleMatrix(shown, ROLE_VALUES), [shown]);

    return (
        <div>
            <PageHeader
                title="Tool catalogue"
                description="What a job of a role can be offered: the harness's own tools and the platform's, with what each touches and whether it needs a person's approval."
                back={<Button asChild size="sm" variant="ghost"><Link to="/playbooks"><ArrowLeftIcon />Back to Studio</Link></Button>}
            />
            <div className="grid gap-6">
                <Notice tone="info" title="Read-only">
                    This console does not enable, disable or run any tool. It shows the same toolset the server builds for a job; change what a role gets in the project&apos;s settings or a harness profile.
                </Notice>
                <Card>
                    <CardHeader>
                        <CardTitle>Tools</CardTitle>
                        <CardDescription>
                            {ready ? `${shown.length} of ${tools.length} tools` : 'Loading the catalogue'} for {role ? ROLES.find((entry) => entry.value === role)?.label : 'every role'}.
                        </CardDescription>
                        <CardAction className="flex flex-wrap items-center gap-2">
                            <div className="flex rounded-md border p-0.5" role="group" aria-label="Catalogue view">
                                <Button size="sm" variant={view === 'table' ? 'secondary' : 'ghost'} className="h-7 px-2" aria-pressed={view === 'table'} onClick={() => setView('table')}>List</Button>
                                <Button size="sm" variant={view === 'matrix' ? 'secondary' : 'ghost'} className="h-7 px-2" aria-pressed={view === 'matrix'} onClick={() => setView('matrix')}>Role matrix</Button>
                            </div>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={!shown.length}
                                title="The rows currently shown, as CSV: what each tool is, what it touches and the roles it is offered to."
                                onClick={() => downloadText('tool-catalogue.csv', toolCatalogCsv(shown), 'text/csv;charset=utf-8')}
                            >
                                <DownloadIcon /> Export CSV
                            </Button>
                        </CardAction>
                    </CardHeader>
                    <CardContent className="grid gap-4">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <SelectField label="Role" value={role} placeholder="Every role" clearLabel="Every role" options={ROLES.map((entry) => ({ ...entry }))} onChange={(next) => setRole(next)} />
                            <TextField label="Search" placeholder="Name or description" aria-label="Search tools" value={search} onChange={setSearch} />
                            <SelectField label="Source" value={source} placeholder="Any source" clearLabel="Any source" options={[{ value: 'native', label: 'Native (harness)' }, { value: 'platform', label: 'Platform (MCP)' }]} onChange={(next) => setSource(next as typeof source)} />
                            <SelectField label="Access" value={access} placeholder="Any access" clearLabel="Any access" options={[{ value: 'read', label: 'Read files' }, { value: 'write', label: 'Write files' }, { value: 'shell', label: 'Shell' }, { value: 'network', label: 'Network' }, { value: 'platform', label: 'Platform records' }]} onChange={(next) => setAccess(next as typeof access)} />
                            <SelectField label="Approval" value={approval} placeholder="Any approval" clearLabel="Any approval" options={[{ value: 'free', label: 'No approval' }, { value: 'sometimes', label: 'Sometimes' }, { value: 'approval', label: 'Needs approval' }, { value: 'none', label: 'Not applicable (native)' }]} onChange={(next) => setApproval(next as ApprovalFilter)} />
                            <SelectField label="Availability" value={availability} placeholder="Any" clearLabel="Any" options={[{ value: 'yes', label: 'Offered' }, { value: 'no', label: 'Not offered' }]} onChange={(next) => setAvailability(next as typeof availability)} />
                        </div>
                        {!ready || list.isLoading ? (
                            <ListSkeleton rows={6} />
                        ) : list.isError ? (
                            <Notice tone="err" title="Could not load the catalogue">{list.error.message} <Button size="sm" variant="outline" onClick={() => void list.refetch()}>Retry</Button></Notice>
                        ) : !shown.length ? (
                            <EmptyState icon={<WrenchIcon />} title="No tool matches">Clear a filter, or pick another role: read-only roles never get tools that write.</EmptyState>
                        ) : view === 'matrix' ? (
                            !matrix.length ? (
                                <EmptyState icon={<WrenchIcon />} title="No platform tool matches">The matrix covers the platform tools only; clear a filter to see them. Native tools are offered to every role.</EmptyState>
                            ) : (
                                <div className="overflow-x-auto">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>Platform tool</TableHead>
                                                {ROLES.map((entry) => (
                                                    <TableHead key={entry.value} className="text-center text-xs font-normal">{entry.label}</TableHead>
                                                ))}
                                                <TableHead className="text-center text-xs font-normal">Offered</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {matrix.map((row) => (
                                                <TableRow key={row.id}>
                                                    <TableCell><code className="font-mono text-xs">{row.name}</code></TableCell>
                                                    {row.offered.map((offered, index) => (
                                                        <TableCell key={ROLES[index].value} className="text-center">
                                                            {offered ? (
                                                                <>
                                                                    <CheckIcon className="mx-auto size-3.5 text-success" aria-hidden="true" />
                                                                    <span className="sr-only">Offered to {ROLES[index].label}</span>
                                                                </>
                                                            ) : (
                                                                <span className="text-muted-foreground" aria-label={`Not offered to ${ROLES[index].label}`}>·</span>
                                                            )}
                                                        </TableCell>
                                                    ))}
                                                    <TableCell className="text-center text-xs text-muted-foreground">{row.offered.filter(Boolean).length} / {row.offered.length}</TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            )
                        ) : (
                            <div className="overflow-x-auto">
                                <Table>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead>Tool</TableHead>
                                            <TableHead>Source</TableHead>
                                            <TableHead>Access</TableHead>
                                            <TableHead>Approval</TableHead>
                                            <TableHead>Roles</TableHead>
                                            <TableHead>Offered</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {shown.map((tool) => (
                                            <TableRow key={`${tool.source}:${tool.id}`} className={cn(!tool.available && 'opacity-60')}>
                                                <TableCell className="min-w-56 max-w-md whitespace-normal">
                                                    <div className="flex items-center gap-2 font-medium">
                                                        {tool.name}
                                                        {tool.source === 'platform' ? <code className="font-mono text-xs font-normal text-muted-foreground">{tool.id}</code> : null}
                                                    </div>
                                                    <p className="text-xs text-muted-foreground">{tool.description}</p>
                                                </TableCell>
                                                <TableCell><Badge variant="outline">{tool.source === 'native' ? 'Native' : 'Platform'}</Badge></TableCell>
                                                <TableCell>
                                                    <div className="flex flex-wrap items-center gap-1">
                                                        <StatusBadge tone={ACCESS_TONE[tool.access]}>{tool.access}</StatusBadge>
                                                        {tool.write ? <StatusBadge tone="warn">writes</StatusBadge> : null}
                                                    </div>
                                                </TableCell>
                                                <TableCell>{tool.approval ? <StatusBadge tone={tool.approval === 'free' ? 'plain' : 'warn'}>{APPROVAL_LABEL[tool.approval]}</StatusBadge> : <span className="text-xs text-muted-foreground">Harness</span>}</TableCell>
                                                <TableCell>
                                                    <div className="flex flex-wrap gap-1">
                                                        {tool.roles.map((entry) => (
                                                            <Badge key={entry} variant="outline" className={cn('text-xs', entry === role && 'border-warning/50 bg-warning/10 text-warning')}>
                                                                {ROLES.find((option) => option.value === entry)?.label ?? entry}
                                                            </Badge>
                                                        ))}
                                                    </div>
                                                </TableCell>
                                                <TableCell>{tool.available ? <StatusBadge tone="ok">Yes</StatusBadge> : <StatusBadge tone="plain">No</StatusBadge>}</TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
