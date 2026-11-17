/** Composition, policy presets, migration, per-phase conditions/capabilities and the harness health card. */
import { useState } from 'react';
import { ActivityIcon, GitMergeIcon, LayersIcon, ShieldIcon, WorkflowIcon } from 'lucide-react';
import { evaluateHarnessCondition, resolvePhaseCapabilities, simulateHarness, type HarnessPhase, type HarnessSpec } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { DataSourceBadge } from '@/components/app/data-source';
import { Field, Notice, StatusBadge, toast } from '@/components/app/kit';
import { parseJsonObject } from '@/lib/studio';
import { IssueList, ResultBlock } from './panels';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

interface DocumentRef {
    kind: string;
    scope: string;
    key: string;
    version: number | null;
}

interface CompositionReport {
    ok: boolean;
    base: DocumentRef | null;
    chain: DocumentRef[];
    overriddenFields: string[];
    inheritedFields: string[];
    issues: Array<{ code: string; message: string; key: string | null }>;
    lint: unknown;
}

const refLabel = (ref: DocumentRef) => `${ref.scope}/${ref.key}${ref.version ? `@v${ref.version}` : ''}`;

/** The base chain and the fields this document overrides, with the merged spec's lint. */
export function HarnessCompositionPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [report, setReport] = useState<CompositionReport | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            setReport((await harnessApi.composition({ document: { scope, key, version } })) as CompositionReport);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><GitMergeIcon className="size-4" /> Composition</p>
            <p className="text-xs text-muted-foreground">A harness may extend another stored harness. Local fields override the base; tools, phases, MCP and skills merge. Cycles and missing bases are refused.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                <GitMergeIcon /> {busy ? 'Resolving…' : 'Show base and overrides'}
            </Button>
            {error ? <Notice tone="err" title="Could not resolve the composition">{error}</Notice> : null}
            {report ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1">
                        {report.chain.map((ref) => <Badge key={`${ref.scope}/${ref.key}/${ref.version}`} variant="secondary">{refLabel(ref)}</Badge>)}
                        {report.base ? <span className="text-muted-foreground">base: {refLabel(report.base)}</span> : <span className="text-muted-foreground">standalone harness</span>}
                    </div>
                    {report.issues.length ? <Notice tone="err" title="Composition problems">{report.issues.map((issue) => <p key={issue.message}>{issue.message}</p>)}</Notice> : <Notice tone="ok" title="Composition is sound">The chain resolves without a cycle.</Notice>}
                    <div className="grid gap-1">
                        <p className="font-medium">Overridden here</p>
                        <div className="flex flex-wrap gap-1">
                            {report.overriddenFields.length ? report.overriddenFields.map((field) => <Badge key={field} variant="outline">{field}</Badge>) : <span className="text-muted-foreground">nothing</span>}
                        </div>
                    </div>
                    <p className="text-muted-foreground">{report.inheritedFields.length} field(s) inherited from the base chain.</p>
                    <IssueList result={report.lint} />
                </div>
            ) : null}
        </section>
    );
}

interface PolicyPreset {
    id: 'safe' | 'balanced' | 'autonomous';
    name: string;
    description: string;
    allow: string[];
    deny: string[];
    approval: Array<{ tool: string; mode: string }>;
    phaseApproval: string;
    budgets: Record<string, number>;
    maxSteps: number;
    subagents: { enabled: boolean; max: number };
}

interface PresetResult {
    changes: string[];
    diff: unknown;
    lint: unknown;
    saved: boolean;
    document: { version: number };
    preset: PolicyPreset;
}

/** Safe / Balanced / Autonomous, with the changes and lint before anything is written. */
export function HarnessPresetPanel({ scope, key, version, canWrite }: { scope: string; key: string; version: number; canWrite: boolean }) {
    const [presets, setPresets] = useState<PolicyPreset[]>([]);
    const [selected, setSelected] = useState<PolicyPreset['id']>('balanced');
    const [result, setResult] = useState<PresetResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.presets();
            setPresets(response.presets as PolicyPreset[]);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const apply = async (save: boolean) => {
        setBusy(true);
        setError('');
        try {
            const response = (await harnessApi.applyPreset({ document: { scope, key, version }, preset: selected, save })) as PresetResult;
            setResult(response);
            if (response.saved) toast.success(`Applied ${response.preset.name} as version ${response.document.version}`);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const shown = presets.find((preset) => preset.id === selected) ?? result?.preset ?? null;

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><ShieldIcon className="size-4" /> Policy presets</p>
            <p className="text-xs text-muted-foreground">One click applies a coherent bundle of tools, approvals, budgets and phase rules. Preview the changes and lint first; saving writes a new version.</p>
            {presets.length === 0 ? (
                <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                    <LayersIcon /> {busy ? 'Reading presets…' : 'Show presets'}
                </Button>
            ) : (
                <div className="grid gap-2">
                    <div className="flex flex-wrap gap-2">
                        {presets.map((preset) => (
                            <Button key={preset.id} type="button" size="sm" variant={selected === preset.id ? 'default' : 'outline'} onClick={() => setSelected(preset.id)}>
                                {preset.name}
                            </Button>
                        ))}
                    </div>
                    {shown ? (
                        <div className="grid gap-1 text-xs text-muted-foreground">
                            <p>{shown.description}</p>
                            <p>Allow: {shown.allow.join(', ') || 'runtime defaults'} · Deny: {shown.deny.join(', ') || 'none'}</p>
                            <p>Approvals: {shown.approval.map((rule) => `${rule.tool}:${rule.mode}`).join(', ') || 'none'} · Phase approval: {shown.phaseApproval}</p>
                            <p>Budgets: {shown.budgets.maxSteps} steps / {shown.budgets.maxMinutes} min / {shown.budgets.maxTokens} tokens / ${shown.budgets.maxCostUsd} · Harness cap {shown.maxSteps}</p>
                        </div>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void apply(false)}>Preview changes</Button>
                        <Button type="button" size="sm" disabled={!canWrite || busy} onClick={() => void apply(true)}>Apply and save</Button>
                    </div>
                </div>
            )}
            {error ? <Notice tone="err" title="Could not apply the preset">{error}</Notice> : null}
            {result ? (
                <div className="grid gap-2 text-xs">
                    <ul className="grid gap-1">
                        {result.changes.map((line) => <li key={line} className="rounded-md border px-2 py-1">{line}</li>)}
                    </ul>
                    <ResultBlock label="Diff" value={result.diff} />
                    <IssueList result={result.lint} />
                </div>
            ) : null}
        </section>
    );
}

interface MigrationPlan {
    ok: boolean;
    spec: unknown;
    steps: Array<{ path: string; before: unknown; after: unknown; reason: string }>;
    legacyFields: string[];
    issues: string[];
}

interface MigrationResult {
    diff: unknown;
    lint: unknown;
    applied: string[];
    saved: boolean;
    document: { version: number };
}

/** Legacy/missing field detection and the deterministic migration, previewed before saving. */
export function HarnessMigrationPanel({ scope, key, version, canWrite }: { scope: string; key: string; version: number; canWrite: boolean }) {
    const [plan, setPlan] = useState<MigrationPlan | null>(null);
    const [result, setResult] = useState<MigrationResult | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const detect = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.migrationPlan({ document: { scope, key, version } });
            setPlan(response.migration as MigrationPlan);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const apply = async (save: boolean) => {
        setBusy(true);
        setError('');
        try {
            const response = (await harnessApi.migrationApply({ document: { scope, key, version }, save })) as MigrationResult;
            setResult(response);
            if (response.saved) toast.success(`Migrated to version ${response.document.version}`);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><WorkflowIcon className="size-4" /> Schema migration</p>
            <p className="text-xs text-muted-foreground">Finds renamed or missing fields (flat tool lists, needs, stopWhen, old completion shapes) and proposes a deterministic migration. Nothing is written until you save.</p>
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void detect()}>
                    <WorkflowIcon /> {busy ? 'Detecting…' : 'Detect legacy fields'}
                </Button>
                {plan?.ok ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void apply(false)}>Preview migration</Button> : null}
                {plan?.ok ? <Button type="button" size="sm" disabled={!canWrite || busy} onClick={() => void apply(true)}>Save as new version</Button> : null}
            </div>
            {error ? <Notice tone="err" title="Could not migrate">{error}</Notice> : null}
            {plan ? (
                <div className="grid gap-2 text-xs">
                    {plan.legacyFields.length ? <div className="flex flex-wrap gap-1">{plan.legacyFields.map((field) => <Badge key={field} variant="outline">{field}</Badge>)}</div> : null}
                    {plan.steps.length === 0 ? <Notice tone="ok" title="Nothing to migrate">The document already uses the current schema.</Notice> : null}
                    {plan.steps.length ? (
                        <ul className="grid gap-1">
                            {plan.steps.map((step) => <li key={step.path} className="rounded-md border px-2 py-1"><code>{step.path}</code> · {step.reason}</li>)}
                        </ul>
                    ) : null}
                    {plan.issues.length ? <Notice tone="err" title="The migration still has problems">{plan.issues.join('; ')}</Notice> : null}
                </div>
            ) : null}
            {result ? (
                <div className="grid gap-2 text-xs">
                    <p className="text-muted-foreground">{result.applied.length} field(s) migrated{result.saved ? ` and saved as version ${result.document.version}` : ' (preview only)'}.</p>
                    <ResultBlock label="Diff" value={result.diff} />
                    <IssueList result={result.lint} />
                </div>
            ) : null}
        </section>
    );
}

interface PhaseView {
    id: string;
    name: string;
    when?: string;
    capabilities?: { mcp?: string[]; skills?: string[] };
}

/** Per-phase `when` conditions and MCP/skills/knowledge narrowing, with a local safe simulation. */
export function HarnessPhasePanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [spec, setSpec] = useState<HarnessSpec | null>(null);
    const [eventKind, setEventKind] = useState('pull_request');
    const [checks, setChecks] = useState('{}');
    const [outputs, setOutputs] = useState('{}');
    const [simulation, setSimulation] = useState<unknown>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.composition({ document: { scope, key, version } });
            setSpec(response.spec as HarnessSpec);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const simulate = () => {
        if (!spec) return;
        const checkValues = parseJsonObject(checks);
        const outputValues = parseJsonObject(outputs);
        if (!checkValues.ok) { setError(checkValues.error); return; }
        if (!outputValues.ok) { setError(outputValues.error); return; }
        setError('');
        try {
            setSimulation(simulateHarness(spec, { kind: eventKind }, { checks: checkValues.value, outputs: outputValues.value }));
        } catch (failure) {
            setError(errorText(failure));
        }
    };

    const phases = (spec?.phases ?? []) as HarnessPhase[];
    const plan = simulation as { plan: Array<{ phaseId: string }>; skipped: Array<{ phaseId: string; expression: string }>; diagnostics: string[] } | null;

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><ActivityIcon className="size-4" /> Conditional phases & capabilities</p>
            <p className="text-xs text-muted-foreground">A phase <code>when</code> expression reads context, checks, outputs and variables; invalid expressions are lint errors. MCP, skills and knowledge are narrowed per phase and may never add what the harness level did not grant.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                {busy ? 'Reading phases…' : 'Show phases'}
            </Button>
            {error ? <Notice tone="err" title="Could not read the phases">{error}</Notice> : null}
            {spec ? (
                <div className="grid gap-2">
                    <ul className="grid gap-1 text-xs">
                        {phases.map((phase) => {
                            const expression = phase.when ?? '';
                            const outcome = expression.trim() ? evaluateHarnessCondition(expression, { context: { eventKind } }) : null;
                            const capabilities = resolvePhaseCapabilities(spec, phase);
                            return (
                                <li key={phase.id} className="grid gap-1 rounded-md border px-2 py-1">
                                    <span className="flex flex-wrap items-center gap-1">
                                        <span className="font-medium">{phase.id}</span>
                                        {expression ? <code className="text-muted-foreground">when {expression}</code> : <span className="text-muted-foreground">always runs</span>}
                                        {outcome ? outcome.ok ? <StatusBadge tone={outcome.value ? 'ok' : 'plain'}>{outcome.value ? 'runs' : 'skipped'}</StatusBadge> : <StatusBadge tone="err">invalid</StatusBadge> : null}
                                    </span>
                                    <span className="text-muted-foreground">MCP: {capabilities.mcp.join(', ') || 'harness level'} · Skills: {capabilities.skills.join(', ') || 'harness level'}{capabilities.knowledge ? ` · Knowledge: ${capabilities.knowledge.query || 'task'} (${capabilities.knowledge.maxChars} chars)` : ''}</span>
                                </li>
                            );
                        })}
                    </ul>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Field label="Event kind"><Textarea value={eventKind} rows={1} className="font-mono text-xs" spellCheck={false} onChange={(event) => setEventKind(event.target.value)} /></Field>
                        <Field label="Checks JSON"><Textarea value={checks} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setChecks(event.target.value)} /></Field>
                        <Field label="Outputs JSON"><Textarea value={outputs} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setOutputs(event.target.value)} /></Field>
                    </div>
                    <Button type="button" size="sm" variant="outline" className="w-fit" onClick={simulate}>Simulate for this event</Button>
                    {plan ? (
                        <div className="grid gap-1 text-xs">
                            <p>Runs: {plan.plan.map((phase) => phase.phaseId).join(', ') || 'none'}</p>
                            <p>Skipped: {plan.skipped.map((phase) => `${phase.phaseId} (${phase.expression})`).join(', ') || 'none'}</p>
                            {plan.diagnostics.length ? <ul className="grid gap-1 text-muted-foreground">{plan.diagnostics.map((line) => <li key={line}>{line}</li>)}</ul> : null}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}

interface HealthReport {
    score: number;
    grade: 'healthy' | 'fair' | 'at_risk' | 'critical';
    reasons: string[];
    trend: { direction: 'up' | 'down' | 'flat'; delta: number; points: number[] };
    components: Array<{ id: 'lint' | 'conformance' | 'usage' | 'canary' | 'coverage'; label: string; score: number; reasons: string[] }>;
}

interface HealthEntry {
    document: { key: string; version: number };
    health: HealthReport;
    lint: { ok: boolean; errors: number; warnings: number };
    usage: { jobs: number; lastUsedAt: string | null };
}

const healthTone = (grade: HealthReport['grade']) => (grade === 'healthy' ? 'ok' : grade === 'fair' ? 'warn' : 'err') as 'ok' | 'warn' | 'err';

function healthSparkline(points: readonly number[], width = 160, height = 32): string {
    if (points.length === 0) return '';
    const x = (index: number) => (points.length === 1 ? width / 2 : (index / (points.length - 1)) * width);
    return points.map((score, index) => `${x(index).toFixed(1)},${(height - (Math.min(100, Math.max(0, score)) / 100) * height).toFixed(1)}`).join(' ');
}

/** Weighted health across every harness in a scope: score, grade, reasons and trend. */
export function HarnessHealthPanel({ scope }: { scope: string }) {
    const [report, setReport] = useState<{ average: number; harnesses: HealthEntry[] } | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            setReport((await harnessApi.health({ scope })) as { average: number; harnesses: HealthEntry[] });
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><ActivityIcon className="size-4" /> Harness health</p>
            <p className="text-xs text-muted-foreground">A weighted score over lint, eval/conformance, recorded usage, configured canary and phase specification. Canary is metadata: “Configured”, never “Passing”. Reasons say what pulls the score down.</p>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void load()}>
                <ActivityIcon /> {busy ? 'Scoring…' : 'Score this scope'}
            </Button>
            {error ? <Notice tone="err" title="Could not score the harnesses">{error}</Notice> : null}
            {report ? (
                report.harnesses.length === 0 ? (
                    <Notice tone="info" title="No harnesses yet">Create a harness to see its health.</Notice>
                ) : (
                    <div className="grid gap-2 text-xs">
                        <div className="flex items-center gap-2">
                            <Badge variant="secondary">scope average {report.average}/100</Badge>
                            <span className="text-muted-foreground">{report.harnesses.length} harness{report.harnesses.length === 1 ? '' : 'es'}, lowest first</span>
                        </div>
                        {report.harnesses.map((entry) => (
                            <div key={entry.document.key} className="grid gap-1 rounded-md border px-3 py-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{entry.document.key}</span>
                                    <StatusBadge tone={healthTone(entry.health.grade)}>{entry.health.score}/100 · {entry.health.grade.replace('_', ' ')}</StatusBadge>
                                    <span className="text-muted-foreground">v{entry.document.version}</span>
                                    <span className={entry.health.trend.direction === 'down' ? 'text-destructive' : 'text-muted-foreground'}>
                                        {entry.health.trend.direction === 'up' ? '▲' : entry.health.trend.direction === 'down' ? '▼' : '■'} {entry.health.trend.delta > 0 ? '+' : ''}{entry.health.trend.delta}
                                    </span>
                                    <svg viewBox="0 0 160 32" className="h-8 w-40" role="img" aria-label={`Health trend for ${entry.document.key}`}>
                                        <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={healthSparkline(entry.health.trend.points)} />
                                    </svg>
                                </div>
                                <div className="flex flex-wrap gap-1">
                                    {entry.health.components.map((component) => (
                                        <span key={component.id} className="flex items-center gap-1 rounded-md border px-1.5 py-0.5">
                                            <span className="font-medium">{component.label}</span>
                                            <span className="text-muted-foreground">{component.score}/100</span>
                                            {component.id === 'canary' ? <StatusBadge tone="plain">Configured</StatusBadge> : null}
                                            {component.id === 'usage' && entry.usage.jobs === 0 ? <DataSourceBadge source="empty" /> : null}
                                            {component.id === 'usage' && entry.usage.jobs > 0 ? <DataSourceBadge source="measured" /> : null}
                                        </span>
                                    ))}
                                </div>
                                <ul className="grid gap-1 text-muted-foreground">
                                    {entry.health.reasons.slice(0, 3).map((line) => <li key={line}>{line}</li>)}
                                </ul>
                            </div>
                        ))}
                    </div>
                )
            ) : null}
        </section>
    );
}
