import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckCircle2Icon, AlertTriangleIcon, InfoIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { StatusBadge } from '@/components/app/kit';
import { lintInstructions, lintSeverity, type LintFinding, type LintSeverity } from '@/lib/memory-context';

const SEVERITY_META: Record<LintSeverity, { label: string; tone: 'err' | 'warn' | 'info' }> = {
    error: { label: 'Contradiction', tone: 'err' },
    warning: { label: 'Needs work', tone: 'warn' },
    info: { label: 'Heads-up', tone: 'info' },
};

/** Offline checks over a project's stored instructions. It never fetches the repository or edits anything. */
export function InstructionsLinter({ instructions, label }: { instructions: string; label: string }) {
    const findings = useMemo(() => lintInstructions(instructions), [instructions]);
    const worst = lintSeverity(findings);
    const counts = {
        error: findings.filter((finding) => finding.severity === 'error').length,
        warning: findings.filter((finding) => finding.severity === 'warning').length,
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    Instructions linter
                    {worst === 'error' || worst === 'warning' ? (
                        <StatusBadge tone={worst === 'error' ? 'err' : 'warn'}>{counts.error} contradictions · {counts.warning} to review</StatusBadge>
                    ) : worst === 'info' ? (
                        <StatusBadge tone="info">No instructions to check</StatusBadge>
                    ) : (
                        <StatusBadge tone="ok"><CheckCircle2Icon className="size-3" />No issues found</StatusBadge>
                    )}
                </CardTitle>
                <CardDescription>
                    Checks the instructions stored for <strong className="break-words">{label}</strong> for contradictions, rules the agent cannot check, and missing build or test
                    commands. It reads the stored text only: the repository&apos;s own files are not fetched.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {!findings.length ? (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground"><CheckCircle2Icon className="size-4" aria-hidden="true" />Build and test commands are present, and no vague or contradicting rule was found.</p>
                ) : (
                    <ul className="grid gap-2">
                        {findings.map((finding, index) => <FindingRow key={`${finding.rule}:${finding.line ?? 0}:${index}`} finding={finding} />)}
                    </ul>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">Heuristic checks, not a guarantee: a person still decides what the instructions mean.</p>
                    <Button asChild size="sm" variant="outline">
                        <Link to="/repositories">Edit project instructions</Link>
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}

function FindingRow({ finding }: { finding: LintFinding }) {
    const meta = SEVERITY_META[finding.severity];
    const Icon = finding.severity === 'error' ? AlertTriangleIcon : finding.severity === 'warning' ? AlertTriangleIcon : InfoIcon;
    return (
        <li className="grid gap-1 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <Badge variant={finding.severity === 'error' ? 'destructive' : 'secondary'}>{meta.label}</Badge>
                <span className="min-w-0 flex-1 text-sm">{finding.message}</span>
                {finding.line ? <span className="text-xs text-muted-foreground">line {finding.line}</span> : null}
            </div>
            {finding.excerpt ? <code className="block overflow-x-auto rounded bg-muted/50 px-2 py-1 text-xs text-muted-foreground">{finding.excerpt}</code> : null}
        </li>
    );
}
