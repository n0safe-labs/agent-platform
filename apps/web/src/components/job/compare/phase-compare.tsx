import { useMemo } from 'react';
import { TimerIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { duration } from '@/lib/format';
import { analyzeRun, compareRuns, type PhaseDelta } from '@/lib/job-phase-compare';
import type { JobEvent } from '@/lib/session';
import type { CompareJob } from './model';

const nameOf = (job: CompareJob): string => job.issueTitle ?? job.sourceRef;
const deltaText = (ms: number | null): string => (ms === null ? '—' : `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${duration(Math.abs(ms))}`);

/**
 * How the compared runs spent their time, phase by phase, and which tools each one leaned on. The slowest differences
 * come first, so a person sees the phase worth reading without scanning the whole table.
 */
export function PhaseComparison({ runs }: { runs: Array<{ job: CompareJob; events: JobEvent[] }> }) {
    const analyses = useMemo(() => runs.map((run) => analyzeRun(run.events, { endedAt: run.job.finishedAt })), [runs]);
    const comparison = useMemo(() => (analyses.length >= 2 ? compareRuns(analyses[0]!, analyses[1]!) : null), [analyses]);
    const leftName = runs[0] ? nameOf(runs[0].job) : 'Left';
    const rightName = runs[1] ? nameOf(runs[1].job) : 'Right';
    const rows: PhaseDelta[] = comparison
        ? comparison.phases
        : (analyses[0]?.phases ?? []).map((phase) => ({ label: phase.label, leftMs: phase.durationMs, rightMs: null, deltaMs: null, leftCalls: phase.toolCalls, rightCalls: 0, slower: 'same' }));

    if (!runs.length || analyses.every((analysis) => analysis.phases.length === 0)) {
        return (
            <Card>
                <CardHeader><CardTitle className="flex items-center gap-2 [&_svg]:size-4"><TimerIcon />By phase and tool</CardTitle></CardHeader>
                <CardContent><p className="text-sm text-muted-foreground">Neither run recorded timed phase or tool events.</p></CardContent>
            </Card>
        );
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 [&_svg]:size-4"><TimerIcon />By phase and tool</CardTitle>
                <CardDescription>
                    {runs.map((run, index) => `${nameOf(run.job)}: ${duration(analyses[index]?.totalMs ?? 0)} · ${analyses[index]?.toolCalls ?? 0} tool calls`).join('  ·  ')}
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {comparison?.slowest.length ? (
                    <div className="grid gap-1.5">
                        <h3 className="text-sm font-medium">Slowest differences</h3>
                        <ul className="grid gap-1.5">
                            {comparison.slowest.map((phase) => (
                                <li key={phase.label} className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-sm">
                                    <Badge variant="outline" className="font-normal">{phase.slower === 'right' ? `${rightName} slower` : `${leftName} slower`}</Badge>
                                    <span className="font-medium">{phase.label}</span>
                                    <span className="text-muted-foreground">
                                        {phase.leftMs !== null ? duration(phase.leftMs) : 'absent'} vs {phase.rightMs !== null ? duration(phase.rightMs) : 'absent'}
                                    </span>
                                    <span className="ml-auto tabular-nums">{deltaText(phase.deltaMs)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}

                <div className="overflow-x-auto">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Phase</TableHead>
                                {runs.map((run) => <TableHead key={run.job.id}>{nameOf(run.job)}</TableHead>)}
                                {comparison ? <TableHead className="text-right">Δ right − left</TableHead> : null}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {rows.map((phase) => (
                                <TableRow key={phase.label}>
                                    <TableCell className="font-medium">{phase.label}</TableCell>
                                    {analyses.map((analysis, column) => {
                                        const entry = analysis.phases.find((candidate) => candidate.label === phase.label);
                                        return (
                                            <TableCell key={`${analysis.firstAt ?? 'run'}-${column}`} className="tabular-nums">
                                                {entry ? `${duration(entry.durationMs)} · ${entry.toolCalls} call${entry.toolCalls === 1 ? '' : 's'}` : <span className="text-muted-foreground">—</span>}
                                            </TableCell>
                                        );
                                    })}
                                    {comparison ? <TableCell className="text-right tabular-nums">{deltaText(phase.deltaMs)}</TableCell> : null}
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>

                <div className="grid gap-1.5">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium"><WrenchIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />Tool calls</h3>
                    {comparison?.tools.length ? (
                        <div className="flex flex-wrap gap-1.5">
                            {comparison.tools.map((tool) => (
                                <Badge key={tool.name} variant="outline" className="gap-1 font-normal" title={`${tool.more === 'same' ? 'Same count' : tool.more === 'right' ? `${rightName} used it more` : `${leftName} used it more`}`}>
                                    <span className="font-mono text-[11px]">{tool.name}</span>
                                    <span className="tabular-nums">{tool.left} → {tool.right}</span>
                                    {tool.delta ? <span className="tabular-nums text-muted-foreground">({tool.delta > 0 ? '+' : ''}{tool.delta})</span> : null}
                                </Badge>
                            ))}
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">Neither run recorded tool calls in the loaded events.</p>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
