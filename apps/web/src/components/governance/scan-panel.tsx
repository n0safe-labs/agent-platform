import { useState } from 'react';
import { EraserIcon, ScanSearchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { StatusBadge } from '@/components/app/kit';
import { scanSummary, scanText, type ScanFinding } from '@/lib/governance';

const TONE = { high: 'err', medium: 'warn', low: 'info' } as const;

/** Purely local preview. The text never leaves the browser; the server has no matching enforcer. */
export function ScanPanel() {
    const [text, setText] = useState('');
    const [findings, setFindings] = useState<ScanFinding[] | null>(null);
    const summary = findings ? scanSummary(findings) : null;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><ScanSearchIcon className="size-4" /> PII &amp; secret scan preview</CardTitle>
                <CardDescription>
                    Paste a log line, prompt or artifact to check for likely emails, phone numbers, card numbers, keys and tokens. This runs entirely in this
                    tab; nothing is uploaded and no server-side scanner or redaction is claimed.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <Textarea
                    rows={10}
                    spellCheck={false}
                    className="font-mono text-xs"
                    placeholder={'Paste text here. Example: authorization: Bearer ghp_…\naccount: person@example.com'}
                    value={text}
                    onChange={(event) => { setText(event.target.value); setFindings(null); }}
                />

                <div className="flex flex-wrap items-center gap-2">
                    <Button onClick={() => setFindings(scanText(text))} disabled={!text.trim()}>
                        <ScanSearchIcon /> Scan locally
                    </Button>
                    <Button variant="outline" onClick={() => { setText(''); setFindings(null); }} disabled={!text && !findings}>
                        <EraserIcon /> Clear
                    </Button>
                    {summary ? (
                        <div className="flex flex-wrap gap-2 text-xs">
                            <StatusBadge tone={summary.high ? 'err' : summary.total ? 'warn' : 'ok'}>{summary.total} finding{summary.total === 1 ? '' : 's'}</StatusBadge>
                            <StatusBadge tone="plain">{summary.secrets} secret{summary.secrets === 1 ? '' : 's'}</StatusBadge>
                            <StatusBadge tone="plain">{summary.pii} PII</StatusBadge>
                            <StatusBadge tone={summary.high ? 'err' : 'plain'}>{summary.high} high</StatusBadge>
                        </div>
                    ) : null}
                </div>

                {findings && !findings.length ? <p className="text-sm text-muted-foreground">No match from the built-in patterns. That is not proof the text is safe; the scanner is deliberately small.</p> : null}

                {findings?.length ? (
                    <div className="overflow-x-auto rounded-lg border">
                        <table className="w-full text-sm">
                            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 font-medium">Severity</th>
                                    <th className="px-3 py-2 font-medium">Kind</th>
                                    <th className="px-3 py-2 font-medium">What</th>
                                    <th className="px-3 py-2 font-medium">Where</th>
                                    <th className="px-3 py-2 font-medium">Redacted preview</th>
                                </tr>
                            </thead>
                            <tbody>
                                {findings.map((finding, index) => (
                                    <tr key={`${finding.rule}:${finding.line}:${finding.column}:${index}`} className="border-t">
                                        <td className="px-3 py-2"><StatusBadge tone={TONE[finding.severity]}>{finding.severity}</StatusBadge></td>
                                        <td className="px-3 py-2 text-xs">{finding.kind}</td>
                                        <td className="px-3 py-2 text-xs">{finding.label}</td>
                                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-muted-foreground">line {finding.line}:{finding.column}</td>
                                        <td className="px-3 py-2 font-mono text-xs">{finding.preview}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : null}

                <p className="text-xs text-muted-foreground">
                    Patterns: private key blocks, AWS access keys, GitHub/Slack tokens, assigned credentials, email, US SSN, phone and Luhn-valid card numbers.
                    Find another category? Add a rule in <code className="font-mono">src/lib/governance.ts</code> and a test beside it.
                </p>
            </CardContent>
        </Card>
    );
}
