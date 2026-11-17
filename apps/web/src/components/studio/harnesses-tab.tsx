import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { HistoryIcon, SaveIcon, ShieldCheckIcon, SparklesIcon } from 'lucide-react';
import { harnessSaveGate, lintHarnessPrompt, type HarnessSpec, type HarnessVariable } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, SelectField, TextField, toast } from '@/components/app/kit';
import { linesOf, names, num, parseJsonObject, prettyJson, str } from '@/lib/studio';
import type { DocumentView } from './documents';
import { useDocumentActions, useDocuments, useDocumentVersions } from './documents';
import { DocumentGrid, IssueList, JsonField, ResultBlock, VersionHistoryDialog } from './panels';
import { compile, diffHarness, lint, parseHarness } from './specs';
import { HarnessCloneButton, HarnessConformancePanel, HarnessDiffPanel, HarnessImportConfigPanel, HarnessLintFixPanel, HarnessSimulatePanel, HarnessTransfer, HarnessValidationPanel } from './harness-tools';
import { HarnessDagPanel } from './harness-dag';
import { HarnessEstimatePanel } from './harness-estimate';
import { HarnessTemplateGallery } from './harness-templates';
import { HarnessConformanceTrendPanel } from './harness-trend';
import { HarnessVariableInferenceDialog, variableLinesFromInference } from './harness-variables';
import { HarnessApprovalField, HarnessCapabilitiesFields, approvalText, harnessCapabilityDraft, harnessCapabilityFields, parseApprovalRules } from './harness-capabilities';
import { HarnessExperimentPanel, HarnessUsagePanel } from './harness-experiments';
import { HarnessOutputContractPanel, HarnessPromptDiffPanel } from './harness-contract';
import { HarnessCapabilityReportPanel, HarnessHookLibraryPanel } from './harness-capability-report';
import { HarnessCompositionPanel, HarnessHealthPanel, HarnessMigrationPanel, HarnessPhasePanel, HarnessPresetPanel } from './harness-advanced';
import { HarnessExplainCard } from './harness-editor';
import { HarnessCostSimulatorPanel } from './harness-cost-simulator';
import { HarnessRolloutPanel } from './harness-rollout';
import { HarnessSnippetsPanel } from './harness-snippets';
import { HarnessScorecardsPanel } from './harness-scorecards';

interface PhaseLine {
    id: string;
    name: string;
    prompt: string;
}

function phaseText(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const phase = entry as Record<string, unknown>;
            const id = str(phase.id);
            if (!id) return [];
            return [`${id} | ${str(phase.name, id)} | ${str(phase.prompt)}`];
        })
        .join('\n');
}

function parsePhases(text: string, extras: ReadonlyMap<string, Record<string, unknown>>): Array<Record<string, unknown>> {
    return linesOf(text).map((line) => {
        const [id = '', name = '', ...rest] = line.split('|').map((part) => part.trim());
        return { ...(extras.get(id) ?? {}), id, name: name || id, prompt: rest.join(' | ') };
    });
}

function variableText(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const variable = entry as Record<string, unknown>;
            const name = str(variable.name ?? variable.key);
            if (!name) return [];
            const fallback = str(variable.default);
            return [fallback ? `${name} = ${fallback}` : name];
        })
        .join('\n');
}

function parseVariables(text: string, extras: ReadonlyMap<string, Record<string, unknown>>): Array<Record<string, unknown>> {
    return linesOf(text).flatMap((line) => {
        const cut = line.search(/[=:]/);
        const name = (cut < 0 ? line : line.slice(0, cut)).trim();
        if (!name) return [];
        const fallback = cut < 0 ? null : line.slice(cut + 1).trim() || null;
        return [{ ...(extras.get(name) ?? {}), name, default: fallback }];
    });
}

/** Names already written in the variable textarea, so an inference never duplicates or overwrites one. */
function variableNamesOf(text: string): string[] {
    return linesOf(text)
        .map((line) => {
            const cut = line.search(/[=:]/);
            return (cut < 0 ? line : line.slice(0, cut)).trim();
        })
        .filter(Boolean);
}

function toolsOf(data: Record<string, unknown>, key: 'allow' | 'deny'): string {
    const tools = data.tools && typeof data.tools === 'object' ? (data.tools as Record<string, unknown>) : {};
    return names(tools[key]).join('\n');
}

function budgetsOf(data: Record<string, unknown>) {
    const phases = Array.isArray(data.phases) ? data.phases : [];
    const first = phases.find((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && Boolean((entry as Record<string, unknown>).budgets));
    const budgets = first && typeof first.budgets === 'object' ? (first.budgets as Record<string, unknown>) : {};
    return {
        maxSteps: num(data.maxSteps, 0),
        maxMinutes: num(budgets.maxMinutes, 0),
        maxTokens: num(budgets.maxTokens, 0),
        maxCostUsd: num(budgets.maxCostUsd, 0),
    };
}

function extrasBy<T extends Record<string, unknown>>(value: unknown, key: string, omit: readonly string[]): Map<string, Record<string, unknown>> {
    const map = new Map<string, Record<string, unknown>>();
    if (!Array.isArray(value)) return map;
    for (const entry of value) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        const id = str(record[key]);
        if (!id) continue;
        map.set(id, Object.fromEntries(Object.entries(record).filter(([field]) => !omit.includes(field))));
    }
    return map;
}

function CompiledView({ compiled }: { compiled: unknown }) {
    const record = compiled && typeof compiled === 'object' ? (compiled as Record<string, unknown>) : null;
    const systemPrompt = record ? str(record.systemPrompt) : '';
    const allowlist = record ? names(record.toolAllowlist) : [];
    const phases = record && Array.isArray(record.phases) ? record.phases : [];
    const budgets = record?.budgets;
    const completionChecks = record?.completionChecks;
    return (
        <div className="grid gap-3">
            {systemPrompt ? (
                <div className="grid gap-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Rendered system prompt</p>
                    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{systemPrompt}</pre>
                </div>
            ) : null}
            <div className="grid gap-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Tool allowlist</p>
                <div className="flex flex-wrap gap-1">{allowlist.length ? allowlist.map((tool) => <Badge key={tool} variant="secondary">{tool}</Badge>) : <span className="text-xs text-muted-foreground">No restriction: the runtime&apos;s own tools apply.</span>}</div>
            </div>
            {budgets !== undefined ? <ResultBlock label="Budgets" value={budgets} /> : null}
            {record?.capabilities !== undefined ? <ResultBlock label="Resolved capabilities" value={record.capabilities} /> : null}
            {phases.length ? (
                <div className="grid gap-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Phases</p>
                    {phases.map((phase, index) => {
                        const entry = phase && typeof phase === 'object' ? (phase as Record<string, unknown>) : {};
                        return (
                            <div key={index} className="rounded-md border px-3 py-2 text-xs">
                                <span className="font-medium">{str(entry.id)}</span> · {str(entry.role)} · {names(entry.toolAllowlist).join(', ') || 'no tools'}
                            </div>
                        );
                    })}
                </div>
            ) : null}
            {completionChecks !== undefined ? <ResultBlock label="Completion checks" value={completionChecks} /> : null}
            {!systemPrompt && !allowlist.length && budgets === undefined ? <ResultBlock label="Compiled harness" value={compiled} /> : null}
        </div>
    );
}

function HarnessSummary({ data, documentKey }: { data: Record<string, unknown>; documentKey: string }) {
    const phases = Array.isArray(data.phases) ? data.phases.length : 0;
    const allow = toolsOf(data, 'allow').split('\n').filter(Boolean);
    const capabilityList = names(data.requiredCapabilities);
    const mcp = names(data.mcp);
    const skills = names(data.skills);
    const model = data.model && typeof data.model === 'object' ? (data.model as Record<string, unknown>) : null;
    const approvals = Array.isArray((data.tools as Record<string, unknown> | undefined)?.approval) ? ((data.tools as Record<string, unknown>).approval as unknown[]) : [];
    return (
        <div className="grid gap-2">
            <p className="line-clamp-2">{str(data.description) || `Harness ${documentKey}`}</p>
            <div className="flex flex-wrap gap-1">
                <Badge variant="secondary">{str(data.version, '1.0.0')}</Badge>
                <Badge variant="secondary">{phases} phase{phases === 1 ? '' : 's'}</Badge>
                <Badge variant="secondary">{allow.length} tool{allow.length === 1 ? '' : 's'}</Badge>
                {mcp.length ? <Badge variant="outline">{mcp.length} MCP</Badge> : null}
                {skills.length ? <Badge variant="outline">{skills.length} skill{skills.length === 1 ? '' : 's'}</Badge> : null}
                {model ? <Badge variant="outline">model {str(model.model) || 'routed'}</Badge> : null}
                {approvals.length ? <Badge variant="outline">{approvals.length} approval{approvals.length === 1 ? '' : 's'}</Badge> : null}
                {capabilityList.length ? <Badge variant="outline">{capabilityList.length} capabilities</Badge> : null}
            </div>
        </div>
    );
}

interface DraftIssue {
    severity: 'error' | 'warning';
    message: string;
}

/** Wide enough for the editor and the Explain column; stacks below lg. Ctrl/Cmd+S is the same action as Save. */
function WorkbenchDialog({ title, description, onSave, onClose, footer, children }: {
    title: string;
    description: string;
    onSave: () => void;
    onClose: () => void;
    footer: ReactNode;
    children: ReactNode;
}) {
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            onSave();
        }
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-6xl" onKeyDown={onKeyDown}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {children}
                <DialogFooter className="flex-wrap">{footer}</DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The save review: a deterministic before/after diff and the version this save will write. */
function SaveReview({ diff, fromVersion, nextVersion, pending }: {
    diff: ReturnType<typeof diffHarness> | null;
    fromVersion: number;
    nextVersion: number;
    pending: boolean;
}) {
    const lines = diff
        ? [
              ...diff.changedFields.map((field) => `Harness ${field} changed.`),
              ...diff.addedPhases.map((id) => `Phase "${id}" added.`),
              ...diff.removedPhases.map((id) => `Phase "${id}" removed.`),
              ...diff.changedPhases.map((change) => `Phase "${change.id}" changed: ${change.changes.join(', ')}.`),
              ...diff.tools.added.map((tool) => `Tool newly allowed: ${tool}.`),
              ...diff.tools.removed.map((tool) => `Tool no longer allowed: ${tool}.`),
              ...diff.tools.deniedAdded.map((tool) => `Tool newly denied: ${tool}.`),
              ...diff.variables.added.map((name) => `Variable "${name}" added.`),
              ...diff.variables.removed.map((name) => `Variable "${name}" removed.`),
              ...diff.variables.changed.map((name) => `Variable "${name}" changed.`),
          ]
        : [];
    return (
        <section className="grid gap-2 rounded-md border border-info/50 bg-info/5 p-3">
            <p className="text-sm font-medium">Review before saving</p>
            <p className="text-xs text-muted-foreground">
                Current v{fromVersion} → this save writes v{nextVersion}. The diff is computed from the stored spec and the draft, deterministically.
            </p>
            {!diff ? <Notice tone="warn" title="No diff">The stored document is not a valid harness spec, so only the new version can be previewed.</Notice> : null}
            {diff?.identical ? <p className="text-xs text-muted-foreground">The draft is identical to the stored version.</p> : null}
            {lines.length ? <ul className="grid gap-0.5 text-xs">{lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}
            {diff?.prompts.length ? (
                <div className="grid gap-2">
                    {diff.prompts.map((prompt) => (
                        <div key={prompt.phaseId} className="grid gap-1">
                            <p className="text-xs font-medium">Prompt · {prompt.phaseId}</p>
                            <div className="grid gap-1 sm:grid-cols-2">
                                <pre className="max-h-40 overflow-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre-wrap">Before: {prompt.before || '(empty)'}</pre>
                                <pre className="max-h-40 overflow-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre-wrap">After: {prompt.after || '(empty)'}</pre>
                            </div>
                        </div>
                    ))}
                </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{pending ? 'Saving…' : `One primary action: Save version ${nextVersion}. Warnings above do not block it.`}</p>
        </section>
    );
}

function HarnessEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const versions = useDocumentVersions({ kind: 'harness', scope: document.scope, key: document.key });
    const phaseExtras = extrasBy(data.phases, 'id', ['id', 'name', 'prompt']);
    const variableExtras = extrasBy(data.variables, 'name', ['name', 'default']);
    const completion = data.completion && typeof data.completion === 'object' ? (data.completion as Record<string, unknown>) : {};
    const [name, setName] = useState(() => str(data.name, document.key));
    const [version, setVersion] = useState(() => str(data.version, '1.0.0'));
    const [description, setDescription] = useState(() => str(data.description));
    const [phases, setPhases] = useState(() => phaseText(data.phases));
    const [allow, setAllow] = useState(() => toolsOf(data, 'allow'));
    const [deny, setDeny] = useState(() => toolsOf(data, 'deny'));
    const [approval, setApproval] = useState(() => approvalText(data));
    const [requiredCapabilities, setRequiredCapabilities] = useState(() => names(data.requiredCapabilities).join('\n'));
    const [capabilities, setCapabilities] = useState(() => harnessCapabilityDraft(data));
    const [variables, setVariables] = useState(() => variableText(data.variables));
    const [budgets, setBudgets] = useState(() => budgetsOf(data));
    const [criteria, setCriteria] = useState(() => names(completion.criteria).join('\n'));
    const [requirePhases, setRequirePhases] = useState(() => names(completion.requirePhases).join('\n'));
    const [verifyCommand, setVerifyCommand] = useState(() => str(completion.verifyCommand));
    const [metadata, setMetadata] = useState<Record<string, unknown>>(() => (data.metadata && typeof data.metadata === 'object' ? (data.metadata as Record<string, unknown>) : {}));
    const [raw, setRaw] = useState(() => prettyJson(data));
    const [rawMode, setRawMode] = useState(false);
    const [problem, setProblem] = useState('');
    const [lintResult, setLintResult] = useState<unknown>(undefined);
    const [compiled, setCompiled] = useState<unknown>(undefined);
    const [providedText, setProvidedText] = useState('{\n  \n}');
    const [providedProblem, setProvidedProblem] = useState('');
    const [inferOpen, setInferOpen] = useState(false);
    /** Prompt edits land here and are merged in `build`, so the fields and the prompt surface stay one draft. */
    const [promptDrafts, setPromptDrafts] = useState<Record<string, string>>({});
    const [selectedPhase, setSelectedPhase] = useState('');
    const [review, setReview] = useState<{ spec: HarnessSpec; diff: ReturnType<typeof diffHarness> | null; version: number } | null>(null);
    const [saveBlocked, setSaveBlocked] = useState(false);

    const addInferredVariables = (inferred: HarnessVariable[]) => {
        if (inferred.length === 0) return;
        setVariables((current) => [...linesOf(current), ...variableLinesFromInference(inferred)].join('\n'));
    };

    const build = (): Record<string, unknown> => ({
        id: str(data.id, document.key),
        name: name.trim(),
        version: version.trim(),
        description: description.trim(),
        requiredCapabilities: linesOf(requiredCapabilities),
        variables: parseVariables(variables, variableExtras),
        phases: parsePhases(phases, phaseExtras).map((phase) => ({
            ...phase,
            prompt: promptDrafts[str(phase.id)] ?? str(phase.prompt),
            budgets: { maxSteps: 0, maxMinutes: budgets.maxMinutes, maxTokens: budgets.maxTokens, maxCostUsd: budgets.maxCostUsd },
        })),
        completion: {
            requirePhases: linesOf(requirePhases),
            requireOutputs: names(completion.requireOutputs),
            criteria: linesOf(criteria),
            verifyCommand: verifyCommand.trim(),
        },
        tools: { allow: linesOf(allow), deny: linesOf(deny), approval: parseApprovalRules(approval) },
        ...harnessCapabilityFields(capabilities),
        maxSteps: budgets.maxSteps,
        metadata,
    });

    /** One deterministic read of the draft: schema, spec lint and prompt lint. Recomputed on every edit. */
    const draft = (): { value: Record<string, unknown> | null; spec: HarnessSpec | null; issues: DraftIssue[] } => {
        const issues: DraftIssue[] = [];
        let value: Record<string, unknown> | null = null;
        if (rawMode) {
            const parsed = parseJsonObject(raw);
            if (parsed.ok) value = parsed.value;
            else issues.push({ severity: 'error', message: parsed.error });
        } else {
            value = build();
        }
        let spec: HarnessSpec | null = null;
        if (value) {
            const parsed = parseHarness(value);
            if (parsed.ok) {
                spec = parsed.value;
                const report = lint(spec);
                for (const issue of report.errors) issues.push({ severity: 'error', message: issue.message });
                for (const issue of report.warnings) issues.push({ severity: 'warning', message: issue.message });
                for (const phase of spec.phases) {
                    for (const issue of lintHarnessPrompt(spec, phase.prompt)) {
                        issues.push({ severity: issue.severity, message: `${phase.id}: ${issue.message}` });
                    }
                }
            } else {
                for (const issue of parsed.issues as Array<{ path?: readonly (string | number)[]; message?: string }>) {
                    const path = (issue.path ?? []).join('.');
                    issues.push({ severity: 'error', message: [`${path}:`, issue.message ?? 'invalid value'].filter(Boolean).join(' ') });
                }
            }
        }
        return { value, spec, issues };
    };

    const current = draft();
    const gate = harnessSaveGate(current.issues);

    const parsedOrProblems = (): ReturnType<typeof parseHarness> | null => {
        if (!current.spec) {
            setLintResult({ errors: current.issues.filter((issue) => issue.severity === 'error').map((issue) => ({ message: issue.message })), warnings: [] });
            setProblem('Fix the errors before compiling.');
            return null;
        }
        setProblem('');
        return { ok: true, value: current.spec };
    };

    const requestSave = () => {
        if (!canWrite) return;
        const going = draft();
        if (!going.spec) {
            setSaveBlocked(true);
            setProblem('The draft does not parse, so there is nothing to save.');
            return;
        }
        const verdict = harnessSaveGate(going.issues);
        if (!verdict.allowed) {
            setSaveBlocked(true);
            setProblem(`${verdict.errors.length} error(s) block the save. Warnings never do.`);
            return;
        }
        setSaveBlocked(false);
        setProblem('');
        const stored = parseHarness(data);
        setReview({ spec: going.spec, diff: stored.ok ? diffHarness(stored.value, going.spec) : null, version: document.version + 1 });
    };

    const persist = async () => {
        if (!review) return;
        try {
            const saved = await actions.put.mutateAsync({ kind: 'harness', scope: document.scope, key: document.key, data: { ...review.spec } });
            const version = (saved as { version?: number } | undefined)?.version;
            toast.success(version ? `Saved as version ${version}` : `Saved as version ${review.version}`);
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the harness');
        }
    };

    const switchMode = (toRaw: boolean) => {
        if (toRaw) setRaw(prettyJson(build()));
        else {
            const parsed = parseJsonObject(raw);
            if (!parsed.ok) { setProblem(parsed.error); return; }
            const value = parsed.value;
            const valueCompletion = value.completion && typeof value.completion === 'object' ? (value.completion as Record<string, unknown>) : {};
            setName(str(value.name, name));
            setVersion(str(value.version, version));
            setDescription(str(value.description));
            setPhases(phaseText(value.phases));
            setAllow(toolsOf(value, 'allow'));
            setDeny(toolsOf(value, 'deny'));
            setApproval(approvalText(value));
            setRequiredCapabilities(names(value.requiredCapabilities).join('\n'));
            setCapabilities(harnessCapabilityDraft(value));
            setVariables(variableText(value.variables));
            setBudgets(budgetsOf(value));
            setCriteria(names(valueCompletion.criteria).join('\n'));
            setRequirePhases(names(valueCompletion.requirePhases).join('\n'));
            setVerifyCommand(str(valueCompletion.verifyCommand));
            setMetadata(value.metadata && typeof value.metadata === 'object' ? (value.metadata as Record<string, unknown>) : {});
        }
        setProblem('');
        setPromptDrafts({});
        setReview(null);
        setRawMode(toRaw);
    };

    const activePhaseId = selectedPhase || current.spec?.phases[0]?.id || '';
    const activePhase = current.spec?.phases.find((phase) => phase.id === activePhaseId) ?? null;

    return (
        <WorkbenchDialog
            title={`Harness · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. One editor: draft, live lint, save diff and Explain.`}
            onSave={() => (review ? void persist() : requestSave())}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <Button type="button" variant="outline" onClick={() => switchMode(!rawMode)}>{rawMode ? 'Back to fields' : 'Raw JSON'}</Button>
                    {review ? <Button type="button" variant="outline" onClick={() => setReview(null)}>Back to editor</Button> : null}
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    {review ? (
                        <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void persist()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : `Save version ${review.version}`}</Button>
                    ) : (
                        <Button type="button" disabled={!canWrite || actions.put.isPending || !gate.allowed} onClick={requestSave}><SaveIcon /> Save version</Button>
                    )}
                </>
            }
        >
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="grid min-w-0 gap-4">
                {problem ? <Notice tone="err" title="The spec is not ready">{problem}</Notice> : null}
                {saveBlocked && !gate.allowed ? (
                    <Notice tone="err" title="Save blocked by errors">Warnings stay visible but never block a version. Fix the errors above, or switch to Raw JSON.</Notice>
                ) : null}
                {!canWrite ? <Notice tone="warn" title="Read-only">You can inspect and simulate this harness; saving needs an administrator.</Notice> : null}

                <section className="grid gap-1.5 rounded-md border p-3" aria-label="Live lint">
                    <div className="flex flex-wrap items-center gap-2">
                        <p className="flex items-center gap-1.5 text-sm font-medium"><ShieldCheckIcon className="size-4" /> Live lint</p>
                        <Badge variant={gate.errors.length ? 'destructive' : 'secondary'}>{gate.errors.length} error(s)</Badge>
                        <Badge variant="outline">{gate.warnings.length} warning(s)</Badge>
                        <Badge variant={gate.allowed ? 'secondary' : 'outline'}>{gate.allowed ? 'save allowed' : 'save blocked'}</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">Runs on every edit against the harness schema, the spec linter and each phase prompt. Only errors block saving.</p>
                    {current.issues.length ? (
                        <ul className="grid gap-1 text-xs" aria-label="Live lint results">
                            {current.issues.slice(0, 12).map((issue, index) => (
                                <li key={`${issue.severity}-${index}-${issue.message}`} className={issue.severity === 'error' ? 'text-destructive' : 'text-warning'}>
                                    {issue.severity === 'error' ? 'Error' : 'Warning'}: {issue.message}
                                </li>
                            ))}
                        </ul>
                    ) : <p className="text-xs text-muted-foreground">No issues. The draft is clean.</p>}
                    {current.issues.length > 12 ? <p className="text-xs text-muted-foreground">{current.issues.length - 12} more issue(s).</p> : null}
                </section>

                {review ? (
                    <SaveReview
                        diff={review.diff}
                        fromVersion={document.version}
                        nextVersion={review.version}
                        pending={actions.put.isPending}
                    />
                ) : null}

                {rawMode ? (
                    <JsonField label="Harness spec" value={raw} onChange={setRaw} rows={18} hint="The form fields are read from this object when you switch back." />
                ) : (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <TextField label="Name" value={name} onChange={setName} />
                            <TextField label="Version" value={version} onChange={setVersion} hint="Semver, for people; the stored history is numbered separately." />
                        </div>
                        <TextField label="Description" value={description} onChange={setDescription} />
                        <Field label="Phases" hint="One per line: phase-id | name | prompt. Prompts support {{variables}}.">
                            <Textarea value={phases} rows={6} className="font-mono text-xs" spellCheck={false} onChange={(event) => setPhases(event.target.value)} />
                        </Field>
                        <Field label="Tools" hint="One tool per line. Allow is the harness-wide allowlist; deny always wins.">
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Textarea value={allow} rows={4} aria-label="Allowed tools" placeholder="Allow" className="font-mono text-xs" spellCheck={false} onChange={(event) => setAllow(event.target.value)} />
                                <Textarea value={deny} rows={4} aria-label="Denied tools" placeholder="Deny" className="font-mono text-xs" spellCheck={false} onChange={(event) => setDeny(event.target.value)} />
                            </div>
                        </Field>
                        <HarnessApprovalField value={approval} onChange={setApproval} />
                        <Field label="Budgets" hint="Zero means unlimited. Phase budgets apply to every phase; max steps is the harness-wide cap.">
                            <div className="grid gap-3 sm:grid-cols-2">
                                <TextField label="Max steps" type="number" value={String(budgets.maxSteps)} onChange={(value) => setBudgets((current) => ({ ...current, maxSteps: num(value, 0) }))} />
                                <TextField label="Max minutes / phase" type="number" value={String(budgets.maxMinutes)} onChange={(value) => setBudgets((current) => ({ ...current, maxMinutes: num(value, 0) }))} />
                                <TextField label="Max tokens / phase" type="number" value={String(budgets.maxTokens)} onChange={(value) => setBudgets((current) => ({ ...current, maxTokens: num(value, 0) }))} />
                                <TextField label="Max cost USD / phase" type="number" value={String(budgets.maxCostUsd)} onChange={(value) => setBudgets((current) => ({ ...current, maxCostUsd: num(value, 0) }))} />
                            </div>
                        </Field>
                        <Field label="Variables" hint="One per line: name = default. Existing types and descriptions are kept.">
                            <Textarea value={variables} rows={4} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
                            <Button type="button" size="sm" variant="ghost" className="w-fit" onClick={() => setInferOpen(true)}><SparklesIcon /> Infer from a sample or prompt</Button>
                        </Field>
                        <Field label="Required capabilities" hint="One per line. A capability may be a tool:name, provider:name or a bare feature.">
                            <Textarea value={requiredCapabilities} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setRequiredCapabilities(event.target.value)} />
                        </Field>
                        <HarnessCapabilitiesFields draft={capabilities} onChange={setCapabilities} />
                        <Field label="Completion" hint="A harness without a completion contract is not valid."> 
                            <div className="grid gap-3">
                                <Textarea value={criteria} rows={3} aria-label="Completion criteria" placeholder="Success criteria, one per line" className="font-mono text-xs" spellCheck={false} onChange={(event) => setCriteria(event.target.value)} />
                                <Textarea value={requirePhases} rows={2} aria-label="Required phases" placeholder="Required phases, one per line" className="font-mono text-xs" spellCheck={false} onChange={(event) => setRequirePhases(event.target.value)} />
                                <TextField label="Verify command" value={verifyCommand} onChange={setVerifyCommand} placeholder="bun run test" />
                            </div>
                        </Field>
                    </>
                )}

                <section className="grid gap-2 rounded-md border p-3">
                    <p className="text-sm font-medium">Phase prompt</p>
                    <p className="text-xs text-muted-foreground">Edit one phase without leaving the draft. The same prompt is linted live above and appears in the save diff.</p>
                    {rawMode ? (
                        <p className="text-xs text-muted-foreground">Raw JSON is the draft; switch back to fields to edit one prompt.</p>
                    ) : current.spec && current.spec.phases.length > 0 ? (
                        <>
                            <SelectField
                                label="Phase"
                                value={activePhaseId}
                                options={current.spec.phases.map((phase) => ({ value: phase.id, label: `${phase.name} (${phase.role})` }))}
                                onChange={(next) => setSelectedPhase(String(next))}
                            />
                            <Field label="Prompt" hint="Placeholders use double braces; unresolved names are lint errors.">
                                <Textarea
                                    value={activePhase?.prompt ?? ''}
                                    rows={10}
                                    className="font-mono text-xs"
                                    spellCheck={false}
                                    onChange={(event) => {
                                        const id = activePhaseId;
                                        if (!id) return;
                                        setPromptDrafts((drafts) => ({ ...drafts, [id]: event.target.value }));
                                    }}
                                />
                            </Field>
                        </>
                    ) : <p className="text-xs text-muted-foreground">No runs yet and no phases: add a phase above to edit its prompt.</p>}
                </section>

                <JsonField label="Variable values for the compile" value={providedText} onChange={setProvidedText} rows={4} error={providedProblem} hint="A JSON object; required variables without a default must be supplied here." />
                <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" onClick={() => { const parsed = parsedOrProblems(); if (parsed?.ok) setLintResult(lint(parsed.value)); }}><ShieldCheckIcon /> Validate & lint</Button>
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                            const parsed = parsedOrProblems();
                            if (!parsed?.ok) return;
                            const values = parseJsonObject(providedText);
                            if (!values.ok) { setProvidedProblem(values.error); return; }
                            setProvidedProblem('');
                            setCompiled(compile(parsed.value, values.value));
                        }}
                    >
                        <SparklesIcon /> Compile
                    </Button>
                </div>
                {lintResult !== undefined ? <IssueList result={lintResult} /> : null}
                {compiled !== undefined ? (
                    <section className="grid gap-2">
                        <p className="text-sm font-medium">Compiled</p>
                        <CompiledView compiled={compiled} />
                    </section>
                ) : null}
            </div>

            <aside className="grid min-w-0 content-start gap-4" aria-label="Explain and cost beside the editor">
                <HarnessExplainCard spec={current.spec} error={!current.spec && current.issues.length ? current.issues[0]!.message : undefined} />
                <HarnessCostSimulatorPanel scope={document.scope} key={document.key} version={document.version} />
            </aside>
            </div>

            <div className="grid gap-4 pt-4">
                <HarnessVariableInferenceDialog
                    open={inferOpen}
                    defaultPrompt={parsePhases(phases, phaseExtras).map((phase) => str(phase.prompt)).join('\n')}
                    existing={variableNamesOf(variables)}
                    onClose={() => setInferOpen(false)}
                    onInferred={addInferredVariables}
                />

                <HarnessDagPanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessCompositionPanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessPresetPanel scope={document.scope} key={document.key} version={document.version} canWrite={canWrite} />

                <HarnessMigrationPanel scope={document.scope} key={document.key} version={document.version} canWrite={canWrite} />

                <HarnessPhasePanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessValidationPanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessLintFixPanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessSimulatePanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessEstimatePanel scope={document.scope} key={document.key} version={document.version} />
                <HarnessRolloutPanel scope={document.scope} key={document.key} version={document.version} canWrite={canWrite} />
                <HarnessSnippetsPanel scope={document.scope} key={document.key} version={document.version} canWrite={canWrite} />

                <HarnessConformancePanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessConformanceTrendPanel scope={document.scope} key={document.key} />

                <HarnessDiffPanel scope={document.scope} key={document.key} versions={versions.data?.documents ?? []} />

                <HarnessExperimentPanel scope={document.scope} key={document.key} version={document.version} />

                <HarnessOutputContractPanel />

                <HarnessPromptDiffPanel scope={document.scope} key={document.key} version={document.version} />

                <p className="text-xs text-muted-foreground">Tip: Ctrl/Cmd+S saves a new version. Keys are stable; use Duplicate for a new name.</p>
            </div>
        </WorkbenchDialog>
    );
}

export function HarnessesTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const documents = useDocuments('harness', scope);

    return (
        <>
            <HarnessTemplateGallery scope={scope} canWrite={canWrite} />
            <HarnessImportConfigPanel scope={scope} />
            <HarnessTransfer scope={scope} documents={documents.data?.documents ?? []} canWrite={canWrite} />
            <HarnessUsagePanel scope={scope} />
            <HarnessHealthPanel scope={scope} />
            <HarnessScorecardsPanel scope={scope} />
            <HarnessCapabilityReportPanel scope={scope} />
            <HarnessHookLibraryPanel scope={scope} />
            <DocumentGrid
                kind="harness"
                scope={scope}
                canWrite={canWrite}
                icon={<SparklesIcon />}
                emptyTitle="No harnesses yet"
                emptyBody="A harness is the agent's shape: its phases, its tools, its budgets and the capabilities it needs. Create one, then compile it to see the exact system prompt the runtime will build."
                createLabel="New harness"
                createData={HARNESS_STARTER}
                summary={(document) => <HarnessSummary data={document.data} documentKey={document.key} />}
                extraActions={(document) => <HarnessCloneButton document={document} onCloned={setEditing} />}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            {editing ? <HarnessEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {history ? (
                <VersionHistoryDialog
                    address={{ kind: 'harness', scope: history.scope, key: history.key }}
                    current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data}
                    canWrite={canWrite}
                    onClose={() => setHistory(null)}
                />
            ) : null}
        </>
    );
}

/** The default a new harness starts from: valid enough to lint, with one phase to edit. */
export const HARNESS_STARTER = {
    name: 'New harness',
    version: '1.0.0',
    description: '',
    requiredCapabilities: [],
    variables: [],
    phases: [{ id: 'work', name: 'Work', role: 'implementer', prompt: 'Do the task.' }],
    completion: { requirePhases: ['work'], requireOutputs: [], criteria: ['The task is done'], verifyCommand: '' },
    tools: { allow: [], deny: [] },
    maxSteps: 0,
    metadata: {},
};
