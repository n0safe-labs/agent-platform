import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { PencilIcon, PlayIcon, PlusIcon, Trash2Icon, WorkflowIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Switch } from '@n0safe-labs/ui/components/shadcn/switch';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, ListSkeleton, Notice, StatusBadge, toast, type Tone } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { relativeTime } from '@/lib/format';

interface AutomationRun {
    id: string;
    automationId: string;
    status: 'matched' | 'skipped' | 'ran' | 'failed';
    trigger: string;
    subjectId: string;
    revision: string;
    at: string;
    message: string;
    dryRun: boolean;
    jobId: string | null;
    links: { job: string | null; automation: string };
}

interface Automation {
    id: string;
    name: string;
    enabled: boolean;
    trigger: string;
    filters: { project: string | null; repository: string | null; role: string | null; labels: string[]; conclusion: string | null };
    action: { kind: 'action' | 'playbook'; id: string; variables: Record<string, string> };
    variables: Record<string, string>;
    caps: { perDay: number };
    dryRun: boolean;
    schedule: { cron: string; timezone: string } | null;
    version: number;
    lastRun: AutomationRun | null;
}

const STATUS_TONE: Record<AutomationRun['status'], Tone> = { ran: 'ok', matched: 'info', skipped: 'warn', failed: 'err' };

const TEMPLATE = {
    name: 'Investigate failed jobs',
    enabled: true,
    trigger: 'job.failed',
    filters: { project: null, repository: null, role: null, labels: [], conclusion: null },
    action: { kind: 'action', id: 'investigate_failure', variables: {} },
    variables: {},
    caps: { perDay: 20 },
    dryRun: false,
    schedule: null,
};

/** The config without the read-only fields the API adds. */
function draftOf(automation: Automation): string {
    const { id: _id, version: _version, lastRun: _lastRun, ...config } = automation;
    return JSON.stringify(config, null, 2);
}

const filtersOf = (automation: Automation): string =>
    [automation.filters.project, automation.filters.repository, automation.filters.role, automation.filters.conclusion, ...automation.filters.labels].filter(Boolean).join(' · ') || 'any event';

const actionOf = (automation: Automation): string => (automation.action.kind === 'playbook' ? `playbook ${automation.action.id.slice(0, 8)}` : automation.action.id);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${apiBaseUrl}/automations${path}`, {
        credentials: 'include',
        ...init,
        headers: { 'content-type': 'application/json', ...init?.headers },
    });
    const body = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
    if (!response.ok) throw new Error(body.message ?? body.error ?? `Request failed (${response.status})`);
    return body as T;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Try again in a moment.');

/**
 * Compact automations panel for Settings: every rule with its toggle, a dry run, its last run and the recent decisions.
 * Editing is JSON for now; the shape is the same one the API stores, so nothing is lost in translation.
 */
export function AutomationsPanel() {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const [editor, setEditor] = useState<{ id: string | null; idText: string; text: string } | null>(null);

    const automations = useQuery({ queryKey: ['automations', 'list'], queryFn: () => call<{ automations: Automation[] }>('/list'), refetchInterval: 30_000 });
    const runs = useQuery({ queryKey: ['automations', 'runs'], queryFn: () => call<{ runs: AutomationRun[] }>('/runs?limit=20'), refetchInterval: 30_000 });
    const refresh = () => queryClient.invalidateQueries({ queryKey: ['automations'] });

    const toggle = useMutation({
        mutationFn: (input: { id: string; enabled: boolean }) => call('/update', { method: 'POST', body: JSON.stringify(input) }),
        onSuccess: () => void refresh(),
        onError: (error) => toast.error(errorText(error)),
    });
    const save = useMutation({
        mutationFn: (input: { id: string | null; idText: string; text: string }) => {
            const config = JSON.parse(input.text) as Record<string, unknown>;
            return input.id
                ? call('/update', { method: 'POST', body: JSON.stringify({ ...config, id: input.id }) })
                : call('/create', { method: 'POST', body: JSON.stringify({ ...config, ...(input.idText.trim() ? { id: input.idText.trim() } : {}) }) });
        },
        onSuccess: () => {
            toast.success('Automation saved');
            setEditor(null);
            void refresh();
        },
        onError: (error) => toast.error(errorText(error)),
    });
    const remove = useMutation({
        mutationFn: (id: string) => call('/remove', { method: 'POST', body: JSON.stringify({ id }) }),
        onSuccess: () => {
            toast.success('Automation removed');
            void refresh();
        },
        onError: (error) => toast.error(errorText(error)),
    });
    const dryRun = useMutation({
        mutationFn: (id: string) => call<{ run: AutomationRun | null; message: string }>('/dry-run', { method: 'POST', body: JSON.stringify({ id }) }),
        onSuccess: (result) => {
            toast.info(result.message);
            void refresh();
        },
        onError: (error) => toast.error(errorText(error)),
    });

    const submit = () => {
        if (!editor) return;
        try {
            JSON.parse(editor.text);
        } catch {
            toast.error('That is not valid JSON');
            return;
        }
        save.mutate(editor);
    };

    const list = automations.data?.automations ?? [];
    const recent = runs.data?.runs ?? [];

    return (
        <Card id="automations">
            <CardHeader className="flex flex-wrap items-start justify-between gap-3">
                <div className="grid gap-1">
                    <CardTitle>Automations</CardTitle>
                    <CardDescription>When an event happens, match one rule and run an action or a playbook. Every decision is recorded below.</CardDescription>
                </div>
                {isAdmin ? (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setEditor({ id: null, idText: '', text: JSON.stringify(TEMPLATE, null, 2) })}
                    >
                        <PlusIcon />New automation
                    </Button>
                ) : null}
            </CardHeader>
            <CardContent className="grid gap-4">
                {editor ? (
                    <div className="grid gap-2 rounded-lg border p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-sm font-medium">{editor.id ? `Edit ${editor.id}` : 'New automation'}</p>
                            <div className="flex items-center gap-2">
                                <Button size="sm" variant="ghost" onClick={() => setEditor(null)}>Cancel</Button>
                                <Button size="sm" onClick={submit} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
                            </div>
                        </div>
                        {!editor.id ? (
                            <Input
                                value={editor.idText}
                                onChange={(event) => setEditor({ ...editor, idText: event.target.value })}
                                placeholder="id (optional; derived from the name)"
                                aria-label="Automation id"
                                className="max-w-sm"
                            />
                        ) : null}
                        <Textarea
                            value={editor.text}
                            onChange={(event) => setEditor({ ...editor, text: event.target.value })}
                            aria-label="Automation definition as JSON"
                            spellCheck={false}
                            className="min-h-72 font-mono text-xs"
                        />
                        <p className="text-xs text-muted-foreground">Triggers: job.failed, job.succeeded, ci.completed, issue.opened, issue.labeled, schedule. Actions: any id from the actions registry, or a playbook id.</p>
                    </div>
                ) : null}

                {automations.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : automations.isError ? (
                    <Notice tone="err" title="Could not load the automations">{errorText(automations.error)}</Notice>
                ) : !list.length ? (
                    <EmptyState icon={<WorkflowIcon />} title="No automation yet">
                        Create one to investigate failures, run tests after a successful job, or start a playbook when an issue is opened.
                    </EmptyState>
                ) : (
                    <ul className="grid gap-3">
                        {list.map((automation) => (
                            <li key={automation.id} className="grid gap-2 rounded-lg border p-3">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="grid min-w-0 gap-0.5">
                                        <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                                            <span className="break-words">{automation.name}</span>
                                            <StatusBadge tone={automation.enabled ? 'ok' : 'plain'}>{automation.enabled ? 'on' : 'off'}</StatusBadge>
                                            <StatusBadge tone="info">{automation.trigger}</StatusBadge>
                                            {automation.dryRun ? <StatusBadge tone="warn">dry run</StatusBadge> : null}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {actionOf(automation)} · {filtersOf(automation)} · max {automation.caps.perDay}/day
                                            {automation.schedule ? ` · ${automation.schedule.cron} (${automation.schedule.timezone})` : ''}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                            {automation.lastRun ? (
                                                <>
                                                    Last: {automation.lastRun.status} · {relativeTime(automation.lastRun.at)}
                                                    {automation.lastRun.jobId ? (
                                                        <>
                                                            {' · '}
                                                            <Link to="/jobs/$jobId" params={{ jobId: automation.lastRun.jobId }} className="underline underline-offset-4">
                                                                job {automation.lastRun.jobId.slice(0, 8)}
                                                            </Link>
                                                        </>
                                                    ) : null}
                                                </>
                                            ) : (
                                                'Never ran'
                                            )}
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1">
                                        <Switch
                                            checked={automation.enabled}
                                            disabled={!isAdmin || toggle.isPending}
                                            aria-label={automation.enabled ? `Disable ${automation.name}` : `Enable ${automation.name}`}
                                            onCheckedChange={(enabled) => toggle.mutate({ id: automation.id, enabled })}
                                        />
                                        <Button size="sm" variant="ghost" onClick={() => dryRun.mutate(automation.id)} disabled={!isAdmin || dryRun.isPending}>
                                            <PlayIcon />Dry run
                                        </Button>
                                        {isAdmin ? (
                                            <>
                                                <Button size="sm" variant="ghost" onClick={() => setEditor({ id: automation.id, idText: '', text: draftOf(automation) })}>
                                                    <PencilIcon />Edit
                                                </Button>
                                                <ConfirmDialog title={`Delete ${automation.name}?`} description="Its definition and history are removed. Running jobs are not affected." confirmLabel="Delete" destructive onConfirm={() => remove.mutate(automation.id)}>
                                                    <Button size="sm" variant="ghost" aria-label={`Delete ${automation.name}`}>
                                                        <Trash2Icon />
                                                    </Button>
                                                </ConfirmDialog>
                                            </>
                                        ) : null}
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}

                <div className="grid gap-2">
                    <p className="text-sm font-medium">Recent runs</p>
                    {runs.isLoading ? (
                        <ListSkeleton rows={2} />
                    ) : !recent.length ? (
                        <p className="text-sm text-muted-foreground">No decision recorded yet. A dry run is recorded here too.</p>
                    ) : (
                        <ul className="grid gap-2">
                            {recent.slice(0, 8).map((run) => (
                                <li key={run.id} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                    <StatusBadge tone={STATUS_TONE[run.status]}>{run.status}</StatusBadge>
                                    <span className="font-medium text-foreground">{run.automationId}</span>
                                    <span>{run.message}</span>
                                    {run.jobId ? (
                                        <Link to="/jobs/$jobId" params={{ jobId: run.jobId }} className="underline underline-offset-4">
                                            job {run.jobId.slice(0, 8)}
                                        </Link>
                                    ) : null}
                                    <span>· {relativeTime(run.at)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
