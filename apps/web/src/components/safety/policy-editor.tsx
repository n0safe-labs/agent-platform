import { useMemo, useState } from 'react';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, Stat, StatusBadge, TextField, toast } from '@/components/app/kit';
import {
    evaluateToolAccess,
    newRuleId,
    TOOL_DECISION_LABEL,
    TOOL_DECISIONS,
    TOOL_ROLES,
    validateToolPolicy,
    type ToolDecision,
    type ToolPolicyDocument,
    type ToolPolicyRule,
} from '@/lib/safety-console';
import { ErrorTextField } from './error-text-field';
import { useLocalDocument } from './use-local-document';

const DEFAULT_POLICY: ToolPolicyDocument = {
    version: 1,
    updatedAt: '',
    rules: [
        { id: 'default-deny-system', tool: '*', path: '/etc', role: 'any', decision: 'deny', note: 'System configuration is never a tool target.' },
        { id: 'default-approve-ticket', tool: 'ticket_create', path: '', role: 'issue_solver', decision: 'approval', note: 'A person approves before the agent opens a ticket.' },
        { id: 'default-allow-read', tool: 'read_file', path: '/repo', role: 'any', decision: 'allow', note: 'Reading the checkout is ordinary work.' },
    ],
};

const TOOL_ROLE_OPTIONS = TOOL_ROLES.map((role) => ({ value: role, label: role === 'any' ? 'Any agent role' : role.replace(/_/g, ' ') }));
const DECISION_OPTIONS = TOOL_DECISIONS.map((decision) => ({ value: decision, label: TOOL_DECISION_LABEL[decision] }));

const emptyDraft = (): ToolPolicyRule => ({ id: newRuleId(), tool: '', path: '', role: 'any', decision: 'approval', note: '' });

const decisionTone = (decision: ToolDecision | null): 'ok' | 'warn' | 'err' | 'plain' => decision === 'allow' ? 'ok' : decision === 'approval' ? 'warn' : decision === 'deny' ? 'err' : 'plain';

export function PolicyEditor() {
    const [document, setDocument, ready] = useLocalDocument<ToolPolicyDocument>('tool-policy', DEFAULT_POLICY);
    const [draft, setDraft] = useState<ToolPolicyRule>(emptyDraft);
    const [draftIssues, setDraftIssues] = useState<Array<{ field: string; message: string }>>([]);
    const [preview, setPreview] = useState({ tool: 'read_file', path: '/repo/src/index.ts', role: 'issue_solver' as (typeof TOOL_ROLES)[number] });
    const [backup, setBackup] = useState('');
    const [backupError, setBackupError] = useState('');
    const issues = useMemo(() => validateToolPolicy(document.rules), [document.rules]);
    const access = useMemo(() => evaluateToolAccess(document.rules, preview), [document.rules, preview]);
    const fieldError = (field: string) => draftIssues.find((issue) => issue.field === field)?.message;

    const save = (rules: ToolPolicyRule[]) => setDocument({ version: 1, updatedAt: new Date().toISOString(), rules });

    const addRule = () => {
        const candidate = { ...draft, tool: draft.tool.trim(), path: draft.path.trim(), note: draft.note.trim() };
        const found = validateToolPolicy([...document.rules, candidate]);
        setDraftIssues(found);
        if (found.length) return;
        save([...document.rules, candidate]);
        setDraft(emptyDraft());
        toast.success('Rule added locally');
    };

    const copyBackup = async () => {
        try {
            await navigator.clipboard.writeText(JSON.stringify(document, null, 2));
            toast.success('Policy JSON copied');
        } catch {
            toast.error('Clipboard is blocked');
        }
    };

    const loadBackup = () => {
        setBackupError('');
        try {
            const parsed = JSON.parse(backup) as ToolPolicyDocument;
            if (!Array.isArray(parsed.rules)) throw new Error('The document has no rules array.');
            if (!parsed.rules.every((rule) => rule && typeof rule.tool === 'string' && typeof rule.path === 'string' && typeof rule.role === 'string' && typeof rule.decision === 'string' && typeof rule.note === 'string')) {
                throw new Error('Every rule needs tool, path, role, decision and note strings.');
            }
            const found = validateToolPolicy(parsed.rules);
            if (found.length) throw new Error(found[0]!.message);
            save(parsed.rules.map((rule) => ({ ...rule, id: rule.id || newRuleId() })));
            toast.success(`Loaded ${parsed.rules.length} rules`);
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : 'Could not read that JSON.');
        }
    };

    if (!ready) return <Notice tone="info">Loading the local policy document…</Notice>;

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle>Tool capability policies</CardTitle>
                    <CardDescription>
                        A local design document: which tools an agent may use, in which path, for which role, and whether a person must approve.
                        The most specific rule wins; equal specificity prefers deny over approval over allow. No match means deny.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Stat label="Rules" value={document.rules.length} />
                        <Stat label="Allow" value={document.rules.filter((rule) => rule.decision === 'allow').length} tone="ok" />
                        <Stat label="Deny or approval" value={document.rules.filter((rule) => rule.decision !== 'allow').length} tone="warn" />
                    </div>
                    <Notice tone="warn" title="Not enforced by the platform yet">
                        The API has no tool-capability policy endpoint, so this document stays in this browser. Export it and apply it to your
                        agent harness, or use agent-requested capabilities (Inbox → Agent requests) for approvals today.
                    </Notice>
                    {issues.length ? (
                        <Notice tone="err" title="The document has problems">
                            <ul className="list-disc pl-4">{issues.map((issue, index) => <li key={`${issue.field}-${index}`}>{issue.message}</li>)}</ul>
                        </Notice>
                    ) : null}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Add a rule</CardTitle>
                    <CardDescription>Tool <code>*</code> applies to every tool; an empty path means any path; <code>any</code> covers every agent role.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 md:grid-cols-2">
                    <ErrorTextField label="Tool" value={draft.tool} onChange={(tool) => setDraft({ ...draft, tool })} placeholder="github.create_issue, read_file, *" error={fieldError('tool')} />
                    <ErrorTextField label="Path prefix" value={draft.path} onChange={(path) => setDraft({ ...draft, path })} placeholder="/repo, /etc, * or empty" error={fieldError('path')} hint="Compared against the agent's path; a prefix matches whole segments only." />
                    <SelectField label="Agent role" value={draft.role} options={TOOL_ROLE_OPTIONS} onChange={(role) => role && setDraft({ ...draft, role: role as ToolPolicyRule['role'] })} />
                    <SelectField label="Decision" value={draft.decision} options={DECISION_OPTIONS} onChange={(decision) => decision && setDraft({ ...draft, decision: decision as ToolDecision })} />
                    <ErrorTextField label="Note" value={draft.note} onChange={(note) => setDraft({ ...draft, note })} placeholder="Why this rule exists" error={fieldError('note')} className="md:col-span-2" />
                    {draftIssues.some((issue) => issue.field === 'rules') ? (
                        <div className="md:col-span-2">
                            <Notice tone="err">{draftIssues.find((issue) => issue.field === 'rules')?.message}</Notice>
                        </div>
                    ) : null}
                    <div className="md:col-span-2">
                        <Button type="button" onClick={addRule}><PlusIcon /> Add rule</Button>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Rules</CardTitle>
                    <CardDescription>Remove a rule with the bin button. Changes are saved in this browser immediately.</CardDescription>
                </CardHeader>
                <CardContent>
                    {!document.rules.length ? <p className="text-sm text-muted-foreground">No rules yet: every tool is denied by default.</p> : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Tool</TableHead>
                                    <TableHead>Path</TableHead>
                                    <TableHead>Role</TableHead>
                                    <TableHead>Decision</TableHead>
                                    <TableHead className="hidden md:table-cell">Note</TableHead>
                                    <TableHead className="w-12"><span className="sr-only">Remove</span></TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {document.rules.map((rule) => (
                                    <TableRow key={rule.id}>
                                        <TableCell className="font-mono text-xs">{rule.tool}</TableCell>
                                        <TableCell className="font-mono text-xs">{rule.path || 'any'}</TableCell>
                                        <TableCell>{rule.role === 'any' ? 'Any' : rule.role.replace(/_/g, ' ')}</TableCell>
                                        <TableCell><StatusBadge tone={decisionTone(rule.decision)}>{TOOL_DECISION_LABEL[rule.decision]}</StatusBadge></TableCell>
                                        <TableCell className="hidden max-w-[28ch] truncate md:table-cell text-muted-foreground">{rule.note || '—'}</TableCell>
                                        <TableCell>
                                            <Button type="button" size="icon" variant="ghost" aria-label={`Remove rule for ${rule.tool}`} onClick={() => save(document.rules.filter((entry) => entry.id !== rule.id))}>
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
                    <CardTitle className="text-base">Check a request</CardTitle>
                    <CardDescription>Ask the document what it would decide for one tool, path and role.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="grid gap-3 md:grid-cols-3">
                        <TextField label="Tool" value={preview.tool} onChange={(tool) => setPreview({ ...preview, tool })} />
                        <TextField label="Path" value={preview.path} onChange={(path) => setPreview({ ...preview, path })} />
                        <SelectField label="Role" value={preview.role} options={TOOL_ROLE_OPTIONS.filter((option) => option.value !== 'any')} onChange={(role) => role && setPreview({ ...preview, role: role as typeof preview.role })} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
                        <StatusBadge tone={decisionTone(access.decision)}>{access.decision ? TOOL_DECISION_LABEL[access.decision] : 'Denied (default)'}</StatusBadge>
                        <span className="text-sm text-muted-foreground">{access.reason}</span>
                        {access.matching > 1 ? <Badge variant="outline" className="ml-auto font-normal">{access.matching} rules matched</Badge> : null}
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Backup</CardTitle>
                    <CardDescription>This document lives only in this browser and this device. Export it to share or keep it.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3">
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={copyBackup}>Copy JSON</Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => setBackup(JSON.stringify(document, null, 2))}>Show JSON</Button>
                    </div>
                    <Field label="Load JSON" error={backupError}>
                        <Textarea value={backup} onChange={(event) => setBackup(event.target.value)} rows={6} className="font-mono text-xs" placeholder="Paste an exported policy document…" />
                    </Field>
                    <div><Button type="button" size="sm" onClick={loadBackup} disabled={!backup.trim()}>Load</Button></div>
                </CardContent>
            </Card>
        </div>
    );
}
