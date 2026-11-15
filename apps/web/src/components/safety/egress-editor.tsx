import { useMemo, useState } from 'react';
import { GlobeIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Notice, SelectField, StatusBadge, TextField, toast } from '@/components/app/kit';
import { EGRESS_METHODS, newRuleId, testEgress, validateEgress, type EgressDocument, type EgressRule } from '@/lib/safety-console';
import { ErrorTextField } from './error-text-field';
import { useLocalDocument } from './use-local-document';

const DEFAULT_EGRESS: EgressDocument = {
    version: 1,
    updatedAt: '',
    rules: [
        { id: 'default-github-api', host: 'api.github.com', pathPrefix: '/', methods: ['GET', 'POST', 'PATCH'], note: 'Read and update issues and pull requests.' },
        { id: 'default-npm', host: 'registry.npmjs.org', pathPrefix: '/', methods: ['GET'], note: 'Package downloads only.' },
        { id: 'default-raw', host: '*.githubusercontent.com', pathPrefix: '/', methods: ['GET'], note: 'Raw files, including subdomains. Does not cover the apex.' },
    ],
};

const METHOD_OPTIONS = EGRESS_METHODS.map((method) => ({ value: method, label: method }));

const parseMethods = (text: string): string[] => [...new Set(text.split(/[,\s]+/).map((method) => method.trim().toUpperCase()).filter(Boolean))];

const emptyDraft = (): EgressRule => ({ id: newRuleId(), host: '', pathPrefix: '/', methods: [], note: '' });

export function EgressEditor() {
    const [document, setDocument, ready] = useLocalDocument<EgressDocument>('egress', DEFAULT_EGRESS);
    const [draft, setDraft] = useState<EgressRule>(emptyDraft);
    const [issues, setIssues] = useState<Array<{ field: string; message: string }>>([]);
    const [testUrl, setTestUrl] = useState('https://api.github.com/repos/acme/app');
    const [testMethod, setTestMethod] = useState<string>('GET');
    const documentIssues = useMemo(() => validateEgress(document.rules), [document.rules]);
    const test = useMemo(() => testEgress(document.rules, testUrl, testMethod), [document.rules, testUrl, testMethod]);
    const fieldError = (field: string) => issues.find((issue) => issue.field === field)?.message;

    const save = (rules: EgressRule[]) => setDocument({ version: 1, updatedAt: new Date().toISOString(), rules });

    const addRule = () => {
        const candidate = { ...draft, host: draft.host.trim().toLowerCase(), pathPrefix: draft.pathPrefix.trim(), note: draft.note.trim() };
        const found = validateEgress([...document.rules, candidate]);
        setIssues(found);
        if (found.length) return;
        save([...document.rules, candidate]);
        setDraft(emptyDraft());
        toast.success('Egress rule added locally');
    };

    if (!ready) return <Notice tone="info">Loading the local egress document…</Notice>;

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><GlobeIcon className="size-4" /> Egress allowlist</CardTitle>
                    <CardDescription>
                        Which hosts and paths the agent may reach when it asks for web access. Rules are deny-by-default: anything not listed here
                        fails. A <code>*.example.com</code> wildcard matches subdomains but not the apex.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <Notice tone="warn" title="Local design document">
                        The platform's real outbound control is the web-access setting and per-job host grants (Inbox → Agent requests), not this
                        document. Keep it as the allowlist you apply to the worker or proxy; it is stored in this browser only.
                    </Notice>
                    {documentIssues.length ? (
                        <Notice tone="err" title="Fix the document">
                            <ul className="list-disc pl-4">{documentIssues.map((issue, index) => <li key={`${issue.field}-${index}`}>{issue.message}</li>)}</ul>
                        </Notice>
                    ) : null}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Add a host</CardTitle>
                    <CardDescription>Bare lowercase hostname. Leave methods empty to allow every method; path default is every path.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 md:grid-cols-2">
                    <ErrorTextField label="Host" value={draft.host} onChange={(host) => setDraft({ ...draft, host })} placeholder="api.github.com or *.github.com" error={fieldError('host')} />
                    <ErrorTextField label="Path prefix" value={draft.pathPrefix} onChange={(pathPrefix) => setDraft({ ...draft, pathPrefix })} placeholder="/v1" error={fieldError('pathPrefix')} hint="Matches whole segments: /v1 allows /v1/x but not /v10." />
                    <ErrorTextField label="Methods" value={draft.methods.join(', ')} onChange={(text) => setDraft({ ...draft, methods: parseMethods(text) })} placeholder="GET, POST (empty = all)" error={fieldError('methods')} hint={EGRESS_METHODS.join(' · ')} />
                    <ErrorTextField label="Note" value={draft.note} onChange={(note) => setDraft({ ...draft, note })} placeholder="Why this host is needed" error={fieldError('note')} />
                    {issues.some((issue) => issue.field === 'rules') ? (
                        <div className="md:col-span-2"><Notice tone="err">{issues.find((issue) => issue.field === 'rules')?.message}</Notice></div>
                    ) : null}
                    <div className="md:col-span-2"><Button type="button" onClick={addRule}><PlusIcon /> Add rule</Button></div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Rules</CardTitle>
                    <CardDescription>{document.rules.length ? `${document.rules.length} allowed destinations.` : 'No destinations: all egress is denied.'}</CardDescription>
                </CardHeader>
                <CardContent>
                    {!document.rules.length ? <p className="text-sm text-muted-foreground">Add the first host above.</p> : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Host</TableHead>
                                    <TableHead>Path</TableHead>
                                    <TableHead>Methods</TableHead>
                                    <TableHead className="hidden md:table-cell">Note</TableHead>
                                    <TableHead className="w-12"><span className="sr-only">Remove</span></TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {document.rules.map((rule) => (
                                    <TableRow key={rule.id}>
                                        <TableCell className="font-mono text-xs">{rule.host}</TableCell>
                                        <TableCell className="font-mono text-xs">{rule.pathPrefix || '/'}</TableCell>
                                        <TableCell>{rule.methods.length ? <span className="flex flex-wrap gap-1">{rule.methods.map((method) => <Badge key={method} variant="outline" className="font-mono text-[0.65rem]">{method}</Badge>)}</span> : <span className="text-muted-foreground">any</span>}</TableCell>
                                        <TableCell className="hidden max-w-[28ch] truncate text-muted-foreground md:table-cell">{rule.note || '—'}</TableCell>
                                        <TableCell>
                                            <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${rule.host}`} onClick={() => save(document.rules.filter((entry) => entry.id !== rule.id))}>
                                                <Trash2Icon />
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Test a URL</CardTitle>
                    <CardDescription>Answers exactly what the rules above would allow. Invalid or non-HTTP URLs fail closed.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_10rem]">
                        <TextField label="URL" value={testUrl} onChange={setTestUrl} placeholder="https://api.github.com/repos/acme/app" />
                        <SelectField label="Method" value={testMethod} options={METHOD_OPTIONS} onChange={(method) => method && setTestMethod(method)} />
                    </div>
                    <Notice tone={test.ok ? 'ok' : 'err'} title={test.ok ? 'Allowed' : 'Denied'}>
                        <span className="flex flex-wrap items-center gap-2">
                            {test.ok ? <StatusBadge tone="ok">Allowed</StatusBadge> : <StatusBadge tone="err">Denied</StatusBadge>}
                            <span>{test.reason}</span>
                            {test.host ? <Badge variant="outline" className="font-mono font-normal">{test.method} {test.host}</Badge> : null}
                        </span>
                    </Notice>
                </CardContent>
            </Card>
        </div>
    );
}
