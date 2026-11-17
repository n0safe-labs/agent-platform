/** Cross-project harness scorecards: success, cost, latency and health in one ranked table, with CSV. */
import { useState } from 'react';
import { DownloadIcon, TrophyIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { downloadText } from '@/lib/studio';
import { DataSourceBadge } from '@/components/app/data-source';
import { Notice } from '@/components/app/kit';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

interface ScorecardRow {
    rank: number;
    project: string;
    harnessKey: string;
    jobs: number;
    successRate: number;
    medianDurationMs: number | null;
    medianCostUsd: number | null;
    healthScore: number | null;
    healthGrade: string | null;
    composite: number;
    grade: string;
    lint: { errors: number; warnings: number };
    notes: string[];
}

interface Scorecards {
    rows: ScorecardRow[];
    totals: { projects: number; harnesses: number; jobs: number; successRate: number; averageComposite: number };
    best: ScorecardRow | null;
    notes: string[];
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const millis = (value: number | null) => (value === null ? '—' : value >= 60_000 ? `${(value / 60_000).toFixed(1)} min` : `${Math.round(value / 1000)} s`);
const cost = (value: number | null) => (value === null ? '—' : `$${value.toFixed(4)}`);

/** Rank every harness with recorded runs across projects. Scope narrows the comparison. */
export function HarnessScorecardsPanel({ scope }: { scope: string }) {
    const [scorecards, setScorecards] = useState<Scorecards | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async (allProjects: boolean) => {
        setBusy(true);
        setError('');
        try {
            setScorecards((await harnessApi.scorecards(allProjects ? {} : { scope })) as Scorecards);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const download = async () => {
        setBusy(true);
        setError('');
        try {
            const { csv } = await harnessApi.scorecardsCsv({ scope });
            downloadText(`harness-scorecards-${scope}.csv`, csv, 'text/csv;charset=utf-8');
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><TrophyIcon className="size-4" /> Harness scorecards</p>
            <p className="text-xs text-muted-foreground">Ranks harnesses with recorded runs by success (45%), health (30%), cost (15%) and latency (10%). The comparison spans projects unless a scope is chosen.</p>
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={busy} onClick={() => void load(false)}>{busy ? 'Loading…' : 'Score this scope'}</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void load(true)}>All projects</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void download()}><DownloadIcon /> CSV</Button>
            </div>
            {error ? <Notice tone="err" title="Could not build the scorecards">{error}</Notice> : null}
            {scorecards ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                        <Badge variant="secondary">{scorecards.totals.projects} project(s)</Badge>
                        <Badge variant="secondary">{scorecards.totals.harnesses} harness(es)</Badge>
                        <span className="flex items-center gap-1"><DataSourceBadge source={scorecards.totals.jobs > 0 ? 'measured' : 'empty'} /><span className="text-muted-foreground">{scorecards.totals.jobs} job(s)</span></span>
                        <Badge variant="secondary">{percent(scorecards.totals.successRate)} success</Badge>
                        <span className="flex items-center gap-1"><DataSourceBadge source="estimated" detail="Weighted score, not a measurement." /><span className="text-muted-foreground">avg score {scorecards.totals.averageComposite}</span></span>
                        {scorecards.best ? <Badge variant="outline">best: {scorecards.best.project}/{scorecards.best.harnessKey}</Badge> : null}
                    </div>
                    {scorecards.rows.length === 0 ? <p className="flex items-center gap-1.5 text-muted-foreground"><DataSourceBadge source="empty" /> No runs yet; scorecards need usage records.</p> : (
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full text-left text-xs">
                                <thead className="bg-muted/50 text-muted-foreground">
                                    <tr>
                                        <th className="px-2 py-1.5 font-medium">#</th>
                                        <th className="px-2 py-1.5 font-medium">Project</th>
                                        <th className="px-2 py-1.5 font-medium">Harness</th>
                                        <th className="px-2 py-1.5 font-medium">Jobs</th>
                                        <th className="px-2 py-1.5 font-medium">Success</th>
                                        <th className="px-2 py-1.5 font-medium">Median time</th>
                                        <th className="px-2 py-1.5 font-medium">Median cost</th>
                                        <th className="px-2 py-1.5 font-medium">Health</th>
                                        <th className="px-2 py-1.5 font-medium">Score</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {scorecards.rows.map((row) => (
                                        <tr key={`${row.project}/${row.harnessKey}`} className="border-t align-top">
                                            <td className="px-2 py-1.5">{row.rank}</td>
                                            <td className="px-2 py-1.5">{row.project}</td>
                                            <td className="px-2 py-1.5">
                                                <span className="font-medium">{row.harnessKey}</span>
                                                {row.lint.errors > 0 ? <span className="block text-destructive">{row.lint.errors} lint error(s)</span> : null}
                                            </td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1">{row.jobs > 0 ? <DataSourceBadge source="measured" /> : <DataSourceBadge source="empty" />}{row.jobs}</span>
                                            </td>
                                            <td className="px-2 py-1.5">{row.jobs > 0 ? percent(row.successRate) : '—'}</td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1">{millis(row.medianDurationMs)}{row.medianDurationMs !== null ? <DataSourceBadge source="measured" /> : null}</span>
                                            </td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1">{cost(row.medianCostUsd)}{row.medianCostUsd !== null ? <DataSourceBadge source="measured" /> : null}</span>
                                            </td>
                                            <td className="px-2 py-1.5">{row.healthScore ?? '—'}{row.healthGrade ? ` · ${row.healthGrade}` : ''}</td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1"><Badge variant={row.grade === 'healthy' ? 'secondary' : 'outline'}>{row.composite} · {row.grade}</Badge><DataSourceBadge source="estimated" detail="Weighted score, not a measurement." /></span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {scorecards.notes.length ? <ul className="grid gap-0.5 text-muted-foreground">{scorecards.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                </div>
            ) : null}
        </section>
    );
}
