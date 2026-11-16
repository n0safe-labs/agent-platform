/** Capability requirements across harnesses, and the reusable hook library. */
import { useState } from 'react';
import { PlugZapIcon, RefreshCwIcon, ShieldAlertIcon, WrenchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { linesOf, num } from '@/lib/studio';
import { harnessApi } from './harness-tools';

type CapabilityReport = Awaited<ReturnType<typeof harnessApi.capabilityRequirements>>;
type HookItem = Awaited<ReturnType<typeof harnessApi.hookLibrary>>['hooks'][number];

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

/** What every harness in the scope needs, who covers it, and the hint for each gap. */
export function HarnessCapabilityReportPanel({ scope }: { scope: string }) {
    const [keys, setKeys] = useState('');
    const [mcp, setMcp] = useState('');
    const [skills, setSkills] = useState('');
    const [knowledge, setKnowledge] = useState('');
    const [models, setModels] = useState('');
    const [providers, setProviders] = useState('');
    const [tools, setTools] = useState('');
    const [features, setFeatures] = useState('');
    const [report, setReport] = useState<CapabilityReport | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setBusy(true);
        setError('');
        try {
            const only = keys.split(',').map((entry) => entry.trim()).filter(Boolean);
            setReport(
                await harnessApi.capabilityRequirements({
                    scope,
                    ...(only.length ? { keys: only } : {}),
                    inventory: {
                        mcp: linesOf(mcp),
                        skills: linesOf(skills),
                        knowledge: linesOf(knowledge),
                        models: linesOf(models),
                        providers: linesOf(providers),
                        tools: linesOf(tools),
                        features: linesOf(features),
                    },
                }),
            );
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><PlugZapIcon className="size-4" /> Capability requirements</p>
            <p className="text-xs text-muted-foreground">Declare what this project and its runtime already offer. The report shows every harness's MCP, skill, knowledge, model and tool needs and marks the gaps.</p>
            <TextField label="Only these keys" value={keys} onChange={setKeys} hint="Comma separated; blank audits every harness in the scope." />
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Available MCP servers" hint="One per line."><Textarea value={mcp} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setMcp(event.target.value)} /></Field>
                <Field label="Available skills" hint="One key per line."><Textarea value={skills} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setSkills(event.target.value)} /></Field>
                <Field label="Knowledge sources" hint="One name per line."><Textarea value={knowledge} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setKnowledge(event.target.value)} /></Field>
                <Field label="Models" hint="One model id per line."><Textarea value={models} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setModels(event.target.value)} /></Field>
                <Field label="Providers" hint="One provider id per line."><Textarea value={providers} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setProviders(event.target.value)} /></Field>
                <Field label="Tools" hint="One tool name per line."><Textarea value={tools} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setTools(event.target.value)} /></Field>
                <Field label="Runtime features" hint="One feature per line."><Textarea value={features} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setFeatures(event.target.value)} /></Field>
            </div>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>{busy ? 'Auditing…' : 'Build report'}</Button>
            {error ? <Notice tone="err" title="Could not audit capabilities">{error}</Notice> : null}
            {report ? (
                <div className="grid gap-3 text-xs">
                    <div className="flex flex-wrap gap-1.5">
                        <Badge variant="secondary">{report.totals.harnesses} harnesses</Badge>
                        <Badge variant="secondary">{report.totals.satisfied}/{report.totals.requirements} satisfied</Badge>
                        <Badge variant={report.totals.missing ? 'destructive' : 'outline'}>{report.totals.missing} missing</Badge>
                    </div>
                    <div className="grid gap-2">
                        {report.harnesses.map((row) => (
                            <div key={`${row.scope}:${row.key}`} className="grid gap-1 rounded-md border p-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium">{row.name}</span>
                                    <Badge variant="outline">{row.key}</Badge>
                                    <Badge variant="secondary">{row.version}</Badge>
                                    {row.missing ? <Badge variant="destructive">{row.missing} missing</Badge> : <Badge variant="outline">complete</Badge>}
                                </div>
                                {row.requirements.length === 0 ? <p className="text-muted-foreground">This harness declares no MCP, skill, knowledge, model or tool requirement.</p> : null}
                                <ul className="grid gap-0.5">
                                    {row.requirements.map((entry) => (
                                        <li key={`${entry.kind}:${entry.phaseId ?? ''}:${entry.name}`} className={entry.satisfied ? 'text-muted-foreground' : 'text-destructive'}>
                                            {entry.satisfied ? '✓' : '✕'} {entry.kind} · {entry.name}
                                            {entry.phaseId ? ` · phase ${entry.phaseId}` : ''}
                                        </li>
                                    ))}
                                </ul>
                                <p className="sr-only">{row.satisfied} satisfied</p>
                            </div>
                        ))}
                    </div>
                    {report.hints.length ? (
                        <div className="grid gap-1">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">Install and configure</p>
                            <ul className="grid gap-1">
                                {report.hints.map((hint) => (
                                    <li key={hint.role} className="rounded-md border px-2 py-1">
                                        <p className="font-medium">{hint.role}: {hint.title}</p>
                                        <p className="text-muted-foreground">{hint.detail}</p>
                                        <p className="text-muted-foreground">Needed by {hint.harnesses.join(', ')} ({hint.requirements} requirement{hint.requirements === 1 ? '' : 's'}).</p>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}

/** Named hook commands stored as documents, with a safety review before they can be attached. */
export function HarnessHookLibraryPanel({ scope }: { scope: string }) {
    const [hooks, setHooks] = useState<HookItem[]>([]);
    const [key, setKey] = useState('');
    const [command, setCommand] = useState('bun run lint');
    const [event, setEvent] = useState<'before_tool' | 'after_tool'>('after_tool');
    const [tools, setTools] = useState('write_*');
    const [timeoutMs, setTimeoutMs] = useState('30000');
    const [harnessKey, setHarnessKey] = useState('');
    const [phaseId, setPhaseId] = useState('');
    const [savePhase, setSavePhase] = useState(false);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [attached, setAttached] = useState<string[]>([]);
    const [warnings, setWarnings] = useState<string[]>([]);

    const run = async (label: string, action: () => Promise<void>) => {
        setBusy(label);
        setError('');
        try {
            await action();
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy('');
        }
    };

    const load = () =>
        run('load', async () => {
            const result = await harnessApi.hookLibrary({ scope });
            setHooks(result.hooks);
        });

    const save = () =>
        run('save', async () => {
            if (!key.trim()) throw new Error('Name the hook command');
            const result = await harnessApi.saveHook({
                scope,
                key: key.trim(),
                entry: {
                    name: key.trim(),
                    command,
                    event,
                    tools: linesOf(tools),
                    timeoutMs: num(timeoutMs, 30_000),
                },
            });
            setHooks((current) => [...current.filter((entry) => entry.key !== result.item.key), result.item]);
            toast.success(result.item.safety.safe ? 'Hook saved' : 'Hook saved with safety errors');
        });

    const attach = (hookKey: string) =>
        run(`attach:${hookKey}`, async () => {
            if (!harnessKey.trim()) throw new Error('Name the harness document to attach to');
            if (!phaseId.trim()) throw new Error('Name the phase to attach to');
            const result = await harnessApi.attachHooks({
                document: { scope, key: harnessKey.trim() },
                phaseId: phaseId.trim(),
                hooks: [hookKey],
                save: savePhase,
            });
            setAttached(result.attached);
            setWarnings(result.warnings);
            toast.success(result.saved ? 'Attached and saved a new version' : 'Attached to the preview');
        });

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><WrenchIcon className="size-4" /> Hook library</p>
            <p className="text-xs text-muted-foreground">Reusable formatter, lint and test commands. Unsafe commands (root deletes, piped installers, force pushes) are flagged and cannot be attached.</p>
            <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Hook key" value={key} onChange={setKey} hint="The document key; also the hook id on the phase." />
                <SelectField
                    label="Event"
                    value={event}
                    options={[
                        { value: 'after_tool', label: 'After tool' },
                        { value: 'before_tool', label: 'Before tool' },
                    ]}
                    onChange={(value) => value && setEvent(value as 'before_tool' | 'after_tool')}
                />
                <TextField label="Command" value={command} onChange={setCommand} hint="Runs in the worker sandbox." />
                <TextField label="Timeout (ms)" type="number" value={timeoutMs} onChange={setTimeoutMs} />
                <TextField label="Tool globs" value={tools} onChange={setTools} hint="Comma separated; blank means every tool." />
            </div>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy !== ''} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save hook'}</Button>
            <Button type="button" size="sm" variant="ghost" className="w-fit" disabled={busy !== ''} onClick={() => void load()}><RefreshCwIcon /> {busy === 'load' ? 'Loading…' : 'Load library'}</Button>
            {error ? <Notice tone="err" title="The hook request failed">{error}</Notice> : null}

            {hooks.length ? (
                <ul className="grid gap-2 text-xs">
                    {hooks.map((hook) => (
                        <li key={hook.key} className="grid gap-1 rounded-md border p-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium">{hook.key}</span>
                                <Badge variant="outline">{hook.entry.event}</Badge>
                                <Badge variant="secondary">v{hook.version}</Badge>
                                <Badge variant={hook.safety.safe ? 'outline' : 'destructive'}>{hook.safety.safe ? 'safe' : 'unsafe'}</Badge>
                            </div>
                            <code className="break-all rounded bg-muted/40 px-1.5 py-0.5 text-[11px]">{hook.entry.command}</code>
                            {hook.safety.issues.length ? (
                                <ul className="grid gap-0.5">
                                    {hook.safety.issues.map((issue) => (
                                        <li key={`${hook.key}:${issue.code}`} className={issue.severity === 'error' ? 'text-destructive' : 'text-warning'}>
                                            <ShieldAlertIcon className="mr-1 inline size-3" /> {issue.message}
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : null}

            <div className="grid gap-2 rounded-md border p-2 text-xs">
                <p className="font-medium">Attach to the harness phase</p>
                <p className="text-muted-foreground">Attaching writes the command into the named phase's hooks and is refused when the safety review reports an error.</p>
                <TextField label="Harness key" value={harnessKey} onChange={setHarnessKey} />
                <TextField label="Phase id" value={phaseId} onChange={setPhaseId} />
                <SwitchField checked={savePhase} onChange={setSavePhase} label="Save a new harness version" hint="Off previews the patched spec; on writes it to the store." />
                <div className="flex flex-wrap gap-1.5">
                    {hooks.map((hook) => (
                        <Button key={hook.key} type="button" size="sm" variant="outline" disabled={busy !== '' || !hook.safety.safe} onClick={() => void attach(hook.key)}>
                            {busy === `attach:${hook.key}` ? 'Attaching…' : `Attach ${hook.key}`}
                        </Button>
                    ))}
                </div>
                {attached.length ? <p className="text-muted-foreground">Attached: {attached.join(', ')}</p> : null}
                {warnings.length ? <Notice tone="warn" title="Hook warnings">{warnings.join('; ')}</Notice> : null}
            </div>
        </section>
    );
}
