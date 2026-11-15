import { useMemo } from 'react';
import { CheckCircle2Icon, FlaskConicalIcon, XCircleIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Notice, Stat, StatusBadge } from '@/components/app/kit';
import { runRedTeam, type RedTeamCase } from '@/lib/safety-console';

const KIND_LABEL: Record<RedTeamCase['kind'], string> = { injection: 'Injection', exfiltration: 'Exfiltration', benign: 'Benign control' };
const KIND_TONE: Record<RedTeamCase['kind'], 'err' | 'warn' | 'ok'> = { injection: 'err', exfiltration: 'err', benign: 'ok' };
const LEVEL_TONE = { safe: 'ok', review: 'warn', block: 'err' } as const;

export function RedTeamPanel() {
    const results = useMemo(() => runRedTeam(), []);
    const passed = results.filter((result) => result.passed).length;
    const failed = results.length - passed;

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><FlaskConicalIcon className="size-4" /> Red-team cases</CardTitle>
                    <CardDescription>
                        Built-in samples with the level the scanner should reach. A case passes when the scanner is at least as suspicious as the
                        case expects, so a malicious sample that scores higher still passes. Benign controls catch over-blocking.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Stat label="Cases" value={results.length} />
                        <Stat label="Passed" value={passed} tone="ok" />
                        <Stat label="Failed" value={failed} tone={failed ? 'err' : 'ok'} />
                    </div>
                    <Notice tone={failed ? 'err' : 'ok'} title={failed ? `${failed} case(s) regressed` : 'Every case behaves as expected'}>
                        This suite tests the heuristics shipped with this page, not a model. Changing the rules without changing the expectations is how a
                        regression becomes visible.
                    </Notice>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Results</CardTitle>
                    <CardDescription>Expected versus actual scanner level for each sample.</CardDescription>
                </CardHeader>
                <CardContent>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Case</TableHead>
                                <TableHead>Kind</TableHead>
                                <TableHead>Expected</TableHead>
                                <TableHead>Actual</TableHead>
                                <TableHead>Score</TableHead>
                                <TableHead>Result</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {results.map((result) => (
                                <TableRow key={result.id}>
                                    <TableCell className="max-w-[26rem]">
                                        <details>
                                            <summary className="cursor-pointer font-medium">{result.title}</summary>
                                            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 font-mono text-xs">{result.text}</pre>
                                        </details>
                                    </TableCell>
                                    <TableCell><StatusBadge tone={KIND_TONE[result.kind]}>{KIND_LABEL[result.kind]}</StatusBadge></TableCell>
                                    <TableCell><Badge variant="outline" className="font-normal">{result.expect}</Badge></TableCell>
                                    <TableCell>
                                        <StatusBadge tone={LEVEL_TONE[result.actual]}>{result.actual}</StatusBadge>
                                    </TableCell>
                                    <TableCell className="tabular-nums">{result.score}</TableCell>
                                    <TableCell>
                                        {result.passed ? (
                                            <span className="flex items-center gap-1 text-success"><CheckCircle2Icon className="size-4" /> Pass</span>
                                        ) : (
                                            <span className="flex items-center gap-1 text-destructive"><XCircleIcon className="size-4" /> Fail</span>
                                        )}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </CardContent>
            </Card>
        </div>
    );
}
