import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { DownloadIcon, FileSearchIcon, GitCompareIcon } from 'lucide-react';
import type { AuditEntry, AuditKind, AuditQuery } from '@agent-platform/api-contracts/modules/audit';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Field, PageHeader, toast } from '@/components/app/kit';
import { PageError, PageLoading } from '@/components/app/states';
import { downloadTextFile } from '@/components/assistant/download';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { diffPreviews } from './context-diff';
import { exportAudit, fetchAudit } from './api';

const KINDS: Array<{ value: AuditKind; label: string }> = [
    { value: 'grant', label: 'Grants' },
    { value: 'tool-call', label: 'Tool calls' },
    { value: 'policy-change', label: 'Policy changes' },
    { value: 'approval', label: 'Approvals' },
];

const emptyFilters: AuditQuery = { limit: 50, offset: 0 };

/** Audit workspace: the ledger (grants, calls, policy changes, approvals, CSV) and a context diff between two jobs. */
export function AuditWorkspacePage() {
    const [tab, setTab] = useState<'ledger' | 'diff'>('ledger');
    return (
        <div className="grid gap-6">
            <PageHeader
                title="Audit"
                description="Every grant, tool call, policy change and approval, with filters and a CSV export. The context diff compares what two jobs were told."
            />
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Audit views">
                <Button variant={tab === 'ledger' ? 'default' : 'outline'} size="sm" role="tab" aria-selected={tab === 'ledger'} onClick={() => setTab('ledger')}>
                    <FileSearchIcon /> Ledger
                </Button>
                <Button variant={tab === 'diff' ? 'default' : 'outline'} size="sm" role="tab" aria-selected={tab === 'diff'} onClick={() => setTab('diff')}>
                    <GitCompareIcon /> Context diff
                </Button>
            </div>
            {tab === 'ledger' ? <AuditLedger /> : <ContextDiffPanel />}
        </div>
    );
}

function AuditLedger() {
    const [filters, setFilters] = useState<AuditQuery>(emptyFilters);
    const [search, setSearch] = useState('');
    const query = useQuery({ queryKey: ['audit', filters], queryFn: () => fetchAudit(filters), refetchInterval: 60_000 });
    const send = useMutation({
        mutationFn: () => exportAudit({ ...filters, limit: 5_000 }),
        onSuccess: (result) => {
            downloadTextFile(result.filename, result.csv, 'text/csv;charset=utf-8');
            toast.success(`Exported ${result.rows} row${result.rows === 1 ? '' : 's'}`);
        },
        onError: (error) => toast.error(error.message),
    });
    const kinds = filters.kinds ?? [];
    const toggleKind = (kind: AuditKind) => {
        const next = kinds.includes(kind) ? kinds.filter((entry) => entry !== kind) : [...kinds, kind];
        setFilters({ ...filters, kinds: next.length ? next : undefined, offset: 0 });
    };

    return (
        <>
            <Card>
                <CardContent className="grid gap-3 pt-6">
                    <div className="flex flex-wrap gap-2">
                        {KINDS.map((kind) => (
                            <Button
                                key={kind.value}
                                variant={kinds.includes(kind.value) ? 'default' : 'outline'}
                                size="sm"
                                aria-pressed={kinds.includes(kind.value)}
                                onClick={() => toggleKind(kind.value)}
                            >
                                {kind.label}
                                {query.data ? <Badge variant="secondary">{query.data.counts[kind.value]}</Badge> : null}
                            </Button>
                        ))}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <Field label="Project" hint="<platform>:<project>">
                            <Input value={filters.project ?? ''} placeholder="github:acme/app" onChange={(event) => setFilters({ ...filters, project: event.target.value || undefined, offset: 0 })} />
                        </Field>
                        <Field label="Job id">
                            <Input value={filters.jobId ?? ''} onChange={(event) => setFilters({ ...filters, jobId: event.target.value || undefined, offset: 0 })} />
                        </Field>
                        <Field label="Actor">
                            <Input value={filters.actor ?? ''} onChange={(event) => setFilters({ ...filters, actor: event.target.value || undefined, offset: 0 })} />
                        </Field>
                        <Field label="From" hint="ISO date or date-time">
                            <Input type="datetime-local" value={filters.from ?? ''} onChange={(event) => setFilters({ ...filters, from: event.target.value || undefined, offset: 0 })} />
                        </Field>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                        <Field label="Search" className="min-w-60 flex-1">
                            <Input
                                value={search}
                                placeholder="summary, project or actor"
                                onChange={(event) => setSearch(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') setFilters({ ...filters, q: search.trim() || undefined, offset: 0 });
                                }}
                            />
                        </Field>
                        <Button variant="outline" onClick={() => setFilters({ ...filters, q: search.trim() || undefined, offset: 0 })}>
                            Search
                        </Button>
                        <Button variant="outline" onClick={() => setFilters(emptyFilters)}>
                            Reset
                        </Button>
                        <Button onClick={() => send.mutate()} disabled={send.isPending || !query.data?.total}>
                            <DownloadIcon /> Export CSV
                        </Button>
                    </div>
                </CardContent>
            </Card>

            {query.isLoading ? (
                <PageLoading rows={5} />
            ) : query.isError ? (
                <PageError title="Audit is unavailable" error={query.error} onRetry={() => void query.refetch()} />
            ) : !query.data?.entries.length ? (
                <EmptyState icon={<FileSearchIcon />} title="Nothing matches">
                    Widen the filters, or wait for a grant, tool call, policy change or approval to be recorded.
                </EmptyState>
            ) : (
                <Card>
                    <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2">
                        <CardTitle>
                            {query.data.total} entr{query.data.total === 1 ? 'y' : 'ies'}
                        </CardTitle>
                        <p className="text-xs text-muted-foreground">
                            Showing {query.data.entries.length} · page {Math.floor((filters.offset ?? 0) / (filters.limit ?? 50)) + 1}
                        </p>
                    </CardHeader>
                    <CardContent className="grid gap-2">
                        {query.data.entries.map((entry) => (
                            <AuditRow key={entry.id} entry={entry} />
                        ))}
                        <div className="flex justify-between gap-2 pt-2">
                            <Button variant="outline" size="sm" disabled={(filters.offset ?? 0) === 0} onClick={() => setFilters({ ...filters, offset: Math.max(0, (filters.offset ?? 0) - (filters.limit ?? 50)) })}>
                                Previous
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={(filters.offset ?? 0) + (filters.limit ?? 50) >= query.data.total}
                                onClick={() => setFilters({ ...filters, offset: (filters.offset ?? 0) + (filters.limit ?? 50) })}
                            >
                                Next
                            </Button>
                        </div>
                    </CardContent>
                </Card>
            )}
        </>
    );
}

const TONE: Record<string, string> = { denied: 'text-destructive', failed: 'text-destructive', revoked: 'text-warning', changed: 'text-info' };

function AuditRow({ entry }: { entry: AuditEntry }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="rounded-md border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{entry.kind}</Badge>
                    {entry.outcome ? <span className={cn('text-xs font-medium', TONE[entry.outcome])}>{entry.outcome}</span> : null}
                    <span className="text-sm">{entry.summary}</span>
                </div>
                <span className="text-xs text-muted-foreground">{relativeTime(entry.at)}</span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{entry.project}</span>
                {entry.actor ? <span>by {entry.actor}</span> : null}
                {entry.jobId ? (
                    <a className="underline" href={`/jobs/${entry.jobId}`}>
                        job {entry.jobId.slice(0, 8)}
                    </a>
                ) : null}
                <button type="button" className="underline" onClick={() => setOpen(!open)} aria-expanded={open}>
                    {open ? 'hide detail' : 'detail'}
                </button>
            </div>
            {open ? <pre className="mt-2 max-h-60 overflow-auto rounded bg-muted p-2 text-xs">{JSON.stringify(entry.detail, null, 2)}</pre> : null}
        </div>
    );
}

function ContextDiffPanel() {
    const [draft, setDraft] = useState({ a: '', b: '' });
    const [pair, setPair] = useState({ a: '', b: '' });
    const a = useQuery({ ...orpc.promptPreview.forJob.queryOptions({ input: { jobId: pair.a } }), enabled: Boolean(pair.a), retry: false });
    const b = useQuery({ ...orpc.promptPreview.forJob.queryOptions({ input: { jobId: pair.b } }), enabled: Boolean(pair.b), retry: false });
    const diff = a.data && b.data ? diffPreviews(a.data, b.data) : null;
    const busy = a.isFetching || b.isFetching;

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle>Compare two jobs</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                    <Field label="Job A" hint="The baseline">
                        <Input value={draft.a} placeholder="job id" onChange={(event) => setDraft({ ...draft, a: event.target.value.trim() })} />
                    </Field>
                    <Field label="Job B" hint="What changed">
                        <Input value={draft.b} placeholder="job id" onChange={(event) => setDraft({ ...draft, b: event.target.value.trim() })} />
                    </Field>
                    <Button disabled={!draft.a || !draft.b || busy} onClick={() => setPair(draft)}>
                        <GitCompareIcon /> Compare
                    </Button>
                </CardContent>
            </Card>
            {a.isError ? <PageError title="Job A preview is unavailable" error={a.error} onRetry={() => void a.refetch()} /> : null}
            {b.isError ? <PageError title="Job B preview is unavailable" error={b.error} onRetry={() => void b.refetch()} /> : null}
            {busy ? <PageLoading rows={3} /> : null}
            {diff ? (
                <Card>
                    <CardHeader>
                        <CardTitle>{diff.same ? 'No context change' : 'Context changed'}</CardTitle>
                    </CardHeader>
                    <CardContent className="grid gap-4">
                        <p className="text-sm text-muted-foreground">
                            {a.data?.repository} · {a.data?.role} → {b.data?.repository} · {b.data?.role}. Token estimate {diff.tokenDelta >= 0 ? '+' : ''}
                            {diff.tokenDelta}.
                        </p>
                        <DiffList label="Prompt lines added" items={diff.addedLines} tone="text-success" />
                        <DiffList label="Prompt lines removed" items={diff.removedLines} tone="text-destructive" />
                        <DiffList label="Tools added" items={diff.addedTools} />
                        <DiffList label="Tools removed" items={diff.removedTools} tone="text-destructive" />
                        <DiffList label="Tool access changed" items={diff.changedTools.map((tool) => `${tool.name}: ${tool.from} → ${tool.to}`)} tone="text-warning" />
                        <DiffList label="Sections added" items={diff.addedSections} />
                        <DiffList label="Sections removed" items={diff.removedSections} tone="text-destructive" />
                        <DiffList label="Sections changed" items={diff.changedSections} tone="text-warning" />
                    </CardContent>
                </Card>
            ) : null}
        </div>
    );
}

function DiffList({ label, items, tone }: { label: string; items: string[]; tone?: string }) {
    if (!items.length) return null;
    return (
        <section className="grid gap-1">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</h3>
            {items.map((item, index) => (
                <pre key={`${item}-${index}`} className={cn('overflow-auto rounded bg-muted px-2 py-1 text-xs', tone)}>
                    {item}
                </pre>
            ))}
        </section>
    );
}
