import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShieldQuestionIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { EmptyState, Field, ListSkeleton, Notice, SelectField, Stat, StatusBadge } from '@/components/app/kit';
import { COVERAGE_LABEL, coverageFilter, coverageState, type CoverageItem, type CoverageState } from '@/components/governance/coverage';
import { orpc } from '@/lib/api';

const STATE_TONE: Record<CoverageState, 'ok' | 'warn' | 'plain'> = { policy: 'ok', exception: 'warn', none: 'plain' };

/**
 * Search and coverage filter over the boards the code host exposes. No endpoint is added: the counts are exactly
 * the shapes `policies.projects` already returns.
 */
export function CoveragePanel() {
    const projects = useQuery(orpc.policies.projects.queryOptions({ input: {} }));
    const [query, setQuery] = useState('');
    const [state, setState] = useState<CoverageState | 'all'>('all');

    const items = useMemo<CoverageItem[]>(
        () =>
            (projects.data?.projects ?? []).map((project) => ({
                id: project.id,
                title: project.title,
                owner: project.owner,
                platformName: project.platformName,
                url: project.url,
                // Only the keys coverageState reads; the rest of the overlay is not needed to count coverage.
                policy: project.policy ? { enabled: project.policy.enabled, overrides: project.policy.overrides } : null,
            })),
        [projects.data],
    );
    const result = useMemo(() => coverageFilter(items, { query, state }), [items, query, state]);

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldQuestionIcon className="size-4" aria-hidden="true" />Policy coverage</CardTitle>
                <CardDescription>
                    Every board the code host reports. “Has policy” is an enabled overlay that changes nothing; “Exceptions” is an overlay that narrows the
                    project or switches the bot off; “No policy” means the board inherits its repositories and is not a covered control here.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {projects.isLoading ? <ListSkeleton rows={3} /> : null}
                {projects.isError ? <Notice tone="err" title="Could not load boards">{projects.error instanceof Error ? projects.error.message : 'Try again in a moment.'}</Notice> : null}
                {projects.data && !projects.data.supported ? <Notice tone="info" title="This code host has no boards">{projects.data.hint ?? 'There is nothing to cover here.'}</Notice> : null}

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_16rem]">
                    <Field label="Search" hint="Board title, owner or platform. Counts follow the search.">
                        <Input value={query} placeholder="search boards…" maxLength={120} onChange={(event) => setQuery(event.target.value)} aria-label="Search boards" />
                    </Field>
                    <SelectField
                        label="Coverage"
                        value={state}
                        options={[
                            { value: 'all', label: `All (${result.counts.total})` },
                            { value: 'policy', label: `${COVERAGE_LABEL.policy} (${result.counts.policy})` },
                            { value: 'exception', label: `${COVERAGE_LABEL.exception} (${result.counts.exception})` },
                            { value: 'none', label: `${COVERAGE_LABEL.none} (${result.counts.none})` },
                        ]}
                        onChange={(next) => setState((next || 'all') as CoverageState | 'all')}
                    />
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                    <Stat label={COVERAGE_LABEL.policy} value={result.counts.policy} tone={result.counts.policy ? 'ok' : 'plain'} />
                    <Stat label={COVERAGE_LABEL.exception} value={result.counts.exception} tone={result.counts.exception ? 'warn' : 'plain'} />
                    <Stat label={COVERAGE_LABEL.none} value={result.counts.none} tone="plain" />
                </div>

                {projects.isLoading ? null : !items.length ? (
                    <EmptyState icon={<ShieldQuestionIcon />} title="No boards to cover">The code host listed no projects, so there is no policy coverage to show.</EmptyState>
                ) : !result.rows.length ? (
                    <EmptyState icon={<ShieldQuestionIcon />} title="Nothing matches">Clear the search or choose another coverage state.</EmptyState>
                ) : (
                    <div className="overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Board</TableHead>
                                    <TableHead>Owner</TableHead>
                                    <TableHead>Platform</TableHead>
                                    <TableHead>Coverage</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {result.rows.map((row) => {
                                    const coverage = coverageState(row);
                                    return (
                                        <TableRow key={row.id}>
                                            <TableCell className="max-w-[28rem]">
                                                {row.url ? (
                                                    <a href={row.url} target="_blank" rel="noreferrer" className="block truncate font-medium hover:underline">{row.title}</a>
                                                ) : (
                                                    <span className="block truncate font-medium">{row.title}</span>
                                                )}
                                            </TableCell>
                                            <TableCell className="max-w-[14rem] truncate text-muted-foreground">{row.owner}</TableCell>
                                            <TableCell className="text-muted-foreground">{row.platformName}</TableCell>
                                            <TableCell><StatusBadge tone={STATE_TONE[coverage]}>{COVERAGE_LABEL[coverage]}</StatusBadge></TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
