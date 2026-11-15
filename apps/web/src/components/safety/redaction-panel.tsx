import { useMemo, useState } from 'react';
import { CopyIcon, EraserIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Notice, Stat, toast } from '@/components/app/kit';
import { redactText } from '@/lib/safety-console';

const SAMPLE = `2026-11-14T09:12:44Z INFO clone https://deploy:hunter2@git.example.com/acme/app
2026-11-14T09:12:45Z INFO GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789
2026-11-14T09:12:46Z WARN request from 10.4.2.19 by dev@example.com
2026-11-14T09:12:47Z DEBUG authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijklmnop
2026-11-14T09:12:48Z INFO workspace /home/runner/work/app
2026-11-14T09:12:49Z ERROR tests failed: 3`;

export function RedactionPanel() {
    const [text, setText] = useState(SAMPLE);
    const result = useMemo(() => redactText(text), [text]);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(result.output);
            toast.success('Redacted text copied');
        } catch {
            toast.error('Clipboard is blocked; select the text instead');
        }
    };

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><EraserIcon className="size-4" /> Redaction preview</CardTitle>
                    <CardDescription>
                        Paste logs, an artifact or a tool result. Secrets, tokens, email addresses, IPs and home paths are replaced locally and counted.
                        Nothing leaves the browser.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    <label className="grid gap-1.5">
                        <span className="text-sm font-medium">Raw text</span>
                        <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={10} className="font-mono text-xs" placeholder="Paste logs or artifact contents…" />
                    </label>
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => setText(SAMPLE)}>Use sample log</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setText('')} disabled={!text}>Clear</Button>
                        <Button type="button" size="sm" variant="outline" onClick={copy} disabled={!result.output}><CopyIcon /> Copy redacted</Button>
                    </div>
                </CardContent>
            </Card>

            <div className="grid gap-3 sm:grid-cols-2">
                <Stat label="Replacements" value={result.total.toLocaleString()} tone={result.total ? 'warn' : 'ok'} />
                <Stat label="Kinds found" value={result.counts.length} tone={result.counts.length ? 'warn' : 'ok'} />
            </div>

            {result.counts.length ? (
                <Card>
                    <CardHeader>
                        <CardTitle className="text-base">What was removed</CardTitle>
                        <CardDescription>Counts per rule. Rules run in order, so a private key is removed before its body is examined.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <ul className="grid gap-2">
                            {result.counts.map((count) => (
                                <li key={count.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                                    <span>{count.label}</span>
                                    <Badge variant="outline" className="tabular-nums">{count.count}</Badge>
                                </li>
                            ))}
                        </ul>
                    </CardContent>
                </Card>
            ) : (
                <Notice tone="ok" title="Nothing matched">No known secret shape was found. This is a preview, not proof: unusual credentials can still be present.</Notice>
            )}

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Redacted output</CardTitle>
                    <CardDescription>What a scrubber using these rules would produce.</CardDescription>
                </CardHeader>
                <CardContent>
                    <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed" aria-label="Redacted text">{result.output || 'Nothing to redact.'}</pre>
                </CardContent>
            </Card>

            <Notice tone="info" title="Covered shapes">
                Private-key blocks, credentials in URLs, secret-looking environment assignments, AWS keys, GitHub tokens, provider API keys,
                JWTs, Authorization headers, email addresses, IPv4 addresses and <code>/home</code> or <code>/Users</code> paths. IPv6, cloud
                session tokens in unusual formats and secrets without a recognizable prefix may pass through.
            </Notice>
        </div>
    );
}
