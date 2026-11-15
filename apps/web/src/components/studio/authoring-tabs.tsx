import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ActivityIcon, CopyIcon, DownloadIcon, FileCode2Icon, HistoryIcon, MessageSquareTextIcon, PlayIcon, SaveIcon, ShieldCheckIcon, UploadIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, LoadingButton, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { downloadText, linesOf, names, promptKeys, renderPrompt, skillFilename, skillMarkdown, str, truthy } from '@/lib/studio';
import type { DocumentView } from './documents';
import { useDocumentActions, useDocuments } from './documents';
import { CopiedButton, DocumentGrid, EditorDialog, IssueList, VersionHistoryDialog } from './panels';

function dependencyLines(value: unknown): string {
    return names(value).join('\n');
}

interface ResolvedGraph {
    skills: Array<{ key: string; version: number; dependencies: Array<{ type: 'skill' | 'tool' | 'capability'; key?: string; version?: number }> }>;
    conflicts: Array<{ type: 'version' | 'disabled' | 'cycle'; key: string; message: string }>;
    missing: string[];
}

/** Compact ASCII view: each skill with its declared skill dependencies, then unresolved and conflicting edges. */
function dependencyGraph({ skills, conflicts, missing }: ResolvedGraph): string {
    const unresolved = new Set(missing);
    const cycles = new Set(conflicts.filter((conflict) => conflict.type === 'cycle').map((conflict) => conflict.key));
    const covered = new Set<string>();
    const lines: string[] = [];
    for (const skill of skills) {
        lines.push(`${skill.key}@${skill.version}`);
        const dependencies = skill.dependencies.filter((dependency): dependency is { type: 'skill'; key: string; version?: number } => dependency.type === 'skill' && Boolean(dependency.key));
        dependencies.forEach((dependency, index) => {
            const label = `skill:${dependency.key}${dependency.version ? `@${dependency.version}` : ''}`;
            covered.add(label);
            const flags = [unresolved.has(label) ? 'missing' : null, cycles.has(dependency.key) ? 'cycle' : null].filter(Boolean);
            lines.push(`  ${index === dependencies.length - 1 ? '└─' : '├─'} ${dependency.key}${dependency.version ? `@${dependency.version}` : ''}${flags.length ? ` [${flags.join(', ')}]` : ''}`);
        });
    }
    for (const key of missing) if (!covered.has(key)) lines.push(`  ! missing ${key}`);
    for (const conflict of conflicts) lines.push(`  ! ${conflict.type}: ${conflict.message}`);
    return lines.length ? lines.join('\n') : 'Nothing resolves here.';
}

/** The checks a skill can be held to without a remote directory: it needs a name and a body, and deps are names. */
function skillIssues(data: Record<string, unknown>): Array<{ level: 'error' | 'warning'; message: string }> {
    const issues: Array<{ level: 'error' | 'warning'; message: string }> = [];
    if (str(data.name).trim().length < 2) issues.push({ level: 'error', message: 'Give the skill a name.' });
    if (str(data.description).trim().length < 10) issues.push({ level: 'warning', message: 'A description of at least ten characters helps other skills find it.' });
    if (!str(data.body).trim()) issues.push({ level: 'error', message: 'Write the body: what the agent should do.' });
    for (const dependency of names(data.dependencies)) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(dependency)) issues.push({ level: 'error', message: `“${dependency}” is not a valid skill name.` });
    }
    return issues;
}

interface SkillCheckRun {
    scope: string;
    key: string;
    documentVersion: number;
    passed: boolean;
    checks: Array<{ case: string; kind: 'contains' | 'notContains' | 'pattern'; value: string; passed: boolean; message: string }>;
}

/** Runs one pasted answer against the skill's declared test-case checks; nothing is saved. */
function SkillCheckRunner({ scope, key }: { scope: string; key: string }) {
    const [sample, setSample] = useState('');
    const [result, setResult] = useState<SkillCheckRun | null>(null);
    const test = useMutation(
        orpc.skills.test.mutationOptions({
            onSuccess: (data) => setResult(data.result as unknown as SkillCheckRun),
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <section className="grid gap-2 rounded-md border p-3">
            <div>
                <p className="text-sm font-medium">Test this skill</p>
                <p className="text-xs text-muted-foreground">Paste an answer; every declared contains, notContains and pattern is scored. Nothing is stored.</p>
            </div>
            <Field label="Sample answer" htmlFor="skill-sample">
                <Textarea id="skill-sample" value={sample} rows={4} className="font-mono text-xs" spellCheck={false} placeholder="Paste the agent answer to check…" onChange={(event) => setSample(event.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
                <LoadingButton loading={test.isPending} disabled={!sample.trim()} onClick={() => test.mutate({ scope, key, sample })}><PlayIcon /> Run checks</LoadingButton>
                {result ? <Badge variant={result.passed ? 'success' : 'destructive'}>{result.passed ? 'Passed' : `Failed · ${result.checks.filter((check) => !check.passed).length} check(s)`}</Badge> : null}
            </div>
            {result && !result.checks.length ? <Notice tone="info" title="No checks declared">Add test cases to the skill (through an imported SKILL.md or the API) to score a sample.</Notice> : null}
            {result?.checks.length ? (
                <ul className="grid gap-1">
                    {result.checks.map((check, index) => (
                        <li key={`${check.case}:${check.kind}:${index}`} className="flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-xs">
                            <span className="font-mono text-muted-foreground">{check.case || 'unnamed case'}</span>
                            <span className="font-mono">{check.kind}</span>
                            <span className="min-w-0 flex-1 break-words">{check.value}</span>
                            <span className="min-w-0 flex-1 break-words text-muted-foreground">{check.message}</span>
                            <Badge variant={check.passed ? 'success' : 'destructive'}>{check.passed ? 'pass' : 'fail'}</Badge>
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}

function SkillEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const [name, setName] = useState(() => str(data.name, document.key));
    const [description, setDescription] = useState(() => str(data.description));
    const [body, setBody] = useState(() => str(data.body));
    const [dependencies, setDependencies] = useState(() => dependencyLines(data.dependencies));
    const [enabled, setEnabled] = useState(() => truthy(data.enabled, true));
    const [checked, setChecked] = useState(false);

    const build = (): Record<string, unknown> => ({ ...data, name: name.trim(), description: description.trim(), body, dependencies: linesOf(dependencies), enabled });
    const file = skillMarkdown(build());
    const issues = skillIssues(build());

    const save = async () => {
        if (issues.some((issue) => issue.level === 'error')) { setChecked(true); return; }
        try {
            await actions.put.mutateAsync({ kind: 'skill', scope: document.scope, key: document.key, data: build() });
            toast.success('Skill saved as a new version');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the skill');
        }
    };

    return (
        <EditorDialog
            title={`Skill · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. The platform expects exactly the SKILL.md shown here.`}
            onSave={() => void save()}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <CopiedButton text={file} label="Copy SKILL.md" />
                    <Button type="button" variant="outline" onClick={() => downloadText(skillFilename(document.key), file)}><DownloadIcon /> Download</Button>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void save()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : 'Save new version'}</Button>
                </>
            }
        >
            <div className="grid gap-4">
                {!canWrite ? <Notice tone="warn" title="Read-only">Saving a skill needs an administrator.</Notice> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                    <TextField label="Name" value={name} onChange={setName} />
                    <SwitchField label="Enabled" hint="Disabled skills are listed but not offered to agents." checked={enabled} onChange={setEnabled} />
                </div>
                <TextField label="Description" value={description} onChange={setDescription} hint="One line: when an agent should reach for this skill." />
                <Field label="Dependencies" hint="One skill name per line. The platform does not discover them remotely; this is the declaration.">
                    <Textarea value={dependencies} rows={3} className="font-mono text-xs" onChange={(event) => setDependencies(event.target.value)} />
                </Field>
                <Field label="Body" hint="The instructions themselves. Markdown is kept as written.">
                    <Textarea value={body} rows={10} className="max-h-[40vh] min-h-40 resize-y font-mono text-xs" spellCheck={false} onChange={(event) => setBody(event.target.value)} />
                </Field>
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => setChecked(true)}><ShieldCheckIcon /> Validate</Button>
                    <span className="text-xs text-muted-foreground">{issues.length ? `${issues.length} thing${issues.length === 1 ? '' : 's'} to look at` : 'Looks ready.'}</span>
                </div>
                {checked || issues.some((issue) => issue.level === 'error') ? <IssueList result={issues} /> : null}
                <SkillCheckRunner scope={document.scope} key={document.key} />
                <div className="grid gap-1">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Expected SKILL.md</p>
                    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{file}</pre>
                </div>
            </div>
        </EditorDialog>
    );
}

/** Reads a SKILL.md in the browser and stores it through the registry, refusing invalid front matter. */
function SkillImport({ scope }: { scope: string }) {
    const queryClient = useQueryClient();
    const [targetScope, setTargetScope] = useState(scope);
    const [key, setKey] = useState('');
    const [markdown, setMarkdown] = useState('');
    const [filename, setFilename] = useState('');
    const [readError, setReadError] = useState('');
    const importMarkdown = useMutation(
        orpc.skills.importMarkdown.mutationOptions({
            onSuccess: (result) => {
                toast.success(`Imported ${result.skill.key} v${result.skill.documentVersion}`);
                setKey('');
                setMarkdown('');
                setFilename('');
                void invalidateRouters(queryClient, 'skills', 'documents');
            },
        }),
    );
    const read = async (file?: File) => {
        if (!file) return;
        try {
            setMarkdown(await file.text());
            setFilename(file.name);
            setReadError('');
        } catch (error) {
            setMarkdown('');
            setFilename('');
            setReadError(error instanceof Error ? error.message : 'Could not read the file');
        }
    };
    const error = readError || importMarkdown.error?.message || '';
    return (
        <section className="rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 className="text-sm font-medium">Import SKILL.md</h3>
                    <p className="text-xs text-muted-foreground">Front matter becomes the definition. Existing test cases survive a re-import.</p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
                    <UploadIcon className="size-4" aria-hidden="true" />{filename || 'Choose a file'}
                    <input key={filename || 'empty'} type="file" accept=".md,.markdown,text/markdown" className="sr-only" onChange={(event) => void read(event.target.files?.[0])} />
                </label>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <TextField label="Scope" value={targetScope} onChange={setTargetScope} hint="global or a project scope" />
                <TextField label="Key" value={key} onChange={setKey} placeholder="reviewer" />
                <Button type="button" disabled={!key.trim() || !markdown || importMarkdown.isPending} onClick={() => importMarkdown.mutate({ scope: targetScope.trim() || scope, key: key.trim(), markdown })}>
                    {importMarkdown.isPending ? 'Importing…' : 'Import'}
                </Button>
            </div>
            {error ? <Notice tone="err" title="Import failed"><span className="block">{error}</span></Notice> : null}
        </section>
    );
}

/** Copies the current definition to another key and optionally another scope through the registry. */
function DuplicateSkillDialog({ document, onClose }: { document: DocumentView; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [toKey, setToKey] = useState(`${document.key}-copy`);
    const [toScope, setToScope] = useState(document.scope);
    const duplicate = useMutation(
        orpc.skills.duplicate.mutationOptions({
            onSuccess: (result) => {
                toast.success(`Copied ${document.key} to ${result.skill.key}`);
                void invalidateRouters(queryClient, 'skills', 'documents');
                onClose();
            },
        }),
    );
    const save = () => {
        if (!toKey.trim()) return;
        duplicate.mutate({ scope: document.scope, key: document.key, toKey: toKey.trim(), toScope: toScope.trim() || undefined });
    };
    return (
        <EditorDialog
            title={`Duplicate ${document.key}`}
            description="Copies the current definition, including dependencies and test cases. A key that already exists is refused."
            onSave={save}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!toKey.trim() || duplicate.isPending} onClick={save}><CopyIcon /> {duplicate.isPending ? 'Copying…' : 'Copy skill'}</Button>
                </>
            }
        >
            <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="New key" value={toKey} onChange={setToKey} />
                <TextField label="Target scope" value={toScope} onChange={setToScope} hint="global, or a project scope such as github:acme/shop" />
            </div>
            {duplicate.error ? <Notice tone="err" title="Could not duplicate"><span className="block">{duplicate.error.message}</span></Notice> : null}
        </EditorDialog>
    );
}

export function SkillsTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const [copying, setCopying] = useState<DocumentView | null>(null);
    const documents = useDocuments('skill', scope);
    return (
        <>
            <DocumentGrid
                kind="skill"
                scope={scope}
                canWrite={canWrite}
                icon={<FileCode2Icon />}
                emptyTitle="No skills yet"
                emptyBody="A skill is a SKILL.md: front matter with its name, description and dependencies, then the instructions. The studio shows exactly what the platform will store."
                createLabel="New skill"
                summary={(document) => (
                    <div className="grid gap-2">
                        <p className="line-clamp-2">{str(document.data.description) || 'No description yet.'}</p>
                        <div className="flex flex-wrap gap-1">
                            <Badge variant={truthy(document.data.enabled, true) ? 'success' : 'secondary'}>{truthy(document.data.enabled, true) ? 'Enabled' : 'Disabled'}</Badge>
                            <Badge variant="secondary">{names(document.data.dependencies).length} dependencies</Badge>
                        </div>
                    </div>
                )}
                extraActions={canWrite ? (document) => (
                    <Button size="sm" variant="ghost" onClick={() => setCopying(document)}><CopyIcon /> Copy as…</Button>
                ) : undefined}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            <SkillImport scope={scope} />
            <EffectiveSkills scope={scope} canWrite={canWrite} />
            <SkillUsage scope={scope} />
            {editing ? <SkillEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {copying ? <DuplicateSkillDialog key={copying.id} document={copying} onClose={() => setCopying(null)} /> : null}
            {history ? (
                <VersionHistoryDialog address={{ kind: 'skill', scope: history.scope, key: history.key }} current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data} canWrite={canWrite} onClose={() => setHistory(null)} />
            ) : null}
        </>
    );
}

/** What a job in this project actually gets: project over global, dependencies first, conflicts shown. */
function EffectiveSkills({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const enabled = scope !== 'global';
    const resolution = useQuery({ ...orpc.skills.resolve.queryOptions({ input: { projectScope: scope } }), enabled, retry: false });
    const available = useQuery({ ...orpc.skills.list.queryOptions({ input: { projectScope: scope } }), enabled });
    const bindings = useQuery({ ...orpc.skills.bindings.queryOptions({ input: { projectScope: scope } }), enabled });
    const bind = useMutation(
        orpc.skills.bind.mutationOptions({
            onSuccess: () => {
                toast.success('Project binding saved');
                for (const key of [orpc.skills.resolve.queryKey({ input: { projectScope: scope } }), orpc.skills.bindings.queryKey({ input: { projectScope: scope } }), orpc.skills.list.queryKey({ input: { projectScope: scope } })]) {
                    void queryClient.invalidateQueries({ queryKey: key });
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!enabled) return null;
    if (resolution.isLoading || !resolution.data) return null;
    const { skills, conflicts, missing } = resolution.data.resolution;
    const bindingOf = (key: string) => (bindings.data?.bindings ?? []).find((entry) => entry.key === key);
    return (
        <section className="rounded-lg border p-4">
            <h3 className="text-sm font-medium">Effective skills for {scope}</h3>
            <p className="mt-1 text-xs text-muted-foreground">Resolved for jobs in this project: bindings pin and disable, dependencies come first.</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
                {skills.length ? skills.map((skill) => <Badge key={skill.key} variant="secondary" title={skill.description}>{skill.name || skill.key}@{skill.version}</Badge>) : <span className="text-sm text-muted-foreground">No skill is effective here.</span>}
            </div>
            <div className="mt-3">
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Dependency graph</p>
                <pre className="mt-1 max-h-60 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre">{dependencyGraph(resolution.data.resolution)}</pre>
            </div>
            {conflicts.length || missing.length ? (
                <ul className="mt-3 grid gap-1 text-xs text-muted-foreground">
                    {conflicts.map((conflict) => <li key={`${conflict.type}:${conflict.key}`}>{conflict.message}</li>)}
                    {missing.map((key) => <li key={key}>Missing dependency: {key}</li>)}
                </ul>
            ) : null}
            {available.data?.skills.length ? (
                <div className="mt-4 grid gap-2">
                    <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Project bindings</h4>
                    {available.data.skills.map((skill) => {
                        const binding = bindingOf(skill.key);
                        // ponytail: document versions are contiguous, so the picker needs no extra query; add a versions query if selective deletion ever lands.
                        const versions = new Set<number>(Array.from({ length: skill.documentVersion }, (_, index) => index + 1));
                        if (binding?.version) versions.add(binding.version);
                        return (
                            <div key={`${skill.scope}:${skill.key}`} className="flex items-center justify-between gap-3 rounded-md border px-2.5 py-1.5">
                                <div className="min-w-0">
                                    <p className="truncate text-sm">{skill.name || skill.key}</p>
                                    <p className="truncate text-xs text-muted-foreground">{skill.scope} · latest v{skill.documentVersion}{binding?.version ? ` · pinned v${binding.version}` : ''}</p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                    <SelectField
                                        className="w-32"
                                        small
                                        value={binding?.version ?? ''}
                                        clearLabel="latest"
                                        options={[...versions].sort((left, right) => right - left).map((version) => ({ value: version, label: `v${version}` }))}
                                        disabled={!canWrite || bind.isPending}
                                        onChange={(value) => bind.mutate({
                                            projectScope: scope,
                                            key: skill.key,
                                            binding: { version: typeof value === 'number' ? value : null, enabled: binding?.enabled ?? skill.enabled, priority: binding?.priority ?? 0 },
                                        })}
                                    />
                                    <SwitchField checked={binding?.enabled ?? skill.enabled} disabled={!canWrite || bind.isPending} onChange={(next) => bind.mutate({ projectScope: scope, key: skill.key, binding: { enabled: next, version: binding?.version ?? null, priority: binding?.priority ?? 0 } })} label={binding?.enabled ?? skill.enabled ? 'On' : 'Off'} />
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </section>
    );
}

/** Prompt inclusions of each skill, counted from the agent job event log. */
function SkillUsage({ scope }: { scope: string }) {
    const [days, setDays] = useState(30);
    const usage = useQuery({ ...orpc.skills.usage.queryOptions({ input: { projectScope: scope === 'global' ? undefined : scope, days } }), retry: false });
    const rows = usage.data?.usage ?? [];
    return (
        <section className="rounded-lg border p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h3 className="text-sm font-medium">Skill usage</h3>
                    <p className="mt-1 text-xs text-muted-foreground">How often each skill was put in an agent prompt{scope === 'global' ? '' : ' for this project'}.</p>
                </div>
                <SelectField className="w-28" small value={days} options={[{ value: 7, label: '7 days' }, { value: 30, label: '30 days' }, { value: 90, label: '90 days' }]} onChange={(value) => setDays(typeof value === 'number' ? value : 30)} />
            </div>
            {usage.isError ? <Notice tone="err" title="Could not load skill usage"><span className="block">{usage.error.message}</span></Notice> : null}
            {usage.isLoading ? <p className="mt-3 text-sm text-muted-foreground">Loading usage…</p> : null}
            {usage.data && !rows.length ? (
                <div className="mt-3">
                    <EmptyState icon={<ActivityIcon />} title="No skill used yet">No skill appeared in an agent prompt in the last {days} days. Jobs that resolve project skills are counted here.</EmptyState>
                </div>
            ) : null}
            {rows.length ? (
                <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="border-b text-left text-xs text-muted-foreground uppercase">
                                <th className="py-1.5 pr-3 font-medium">Skill</th>
                                <th className="py-1.5 pr-3 font-medium">Uses</th>
                                <th className="py-1.5 pr-3 font-medium">Jobs</th>
                                <th className="py-1.5 pr-3 font-medium">Last used</th>
                                <th className="py-1.5 font-medium">Repositories</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <tr key={row.key} className="border-b last:border-0">
                                    <td className="py-1.5 pr-3 font-mono text-xs">{row.key}</td>
                                    <td className="py-1.5 pr-3 tabular-nums">{row.count}</td>
                                    <td className="py-1.5 pr-3 tabular-nums">{row.jobs}</td>
                                    <td className="py-1.5 pr-3 text-xs text-muted-foreground">{relativeTime(row.lastUsed)}</td>
                                    <td className="max-w-[40ch] truncate py-1.5 text-xs text-muted-foreground">{row.repositories.join(', ') || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
        </section>
    );
}

function promptVariableLines(value: unknown): string {
    if (!Array.isArray(value)) return '';
    return value
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const variable = entry as Record<string, unknown>;
            const name = str(variable.name ?? variable.key);
            return name ? [`${name} = ${str(variable.default ?? variable.value)}`] : [];
        })
        .join('\n');
}

function parsePromptVariables(text: string): Array<{ name: string; default: string }> {
    return linesOf(text).flatMap((line) => {
        const cut = line.search(/[=:]/);
        return cut < 1 ? [] : [{ name: line.slice(0, cut).trim(), default: line.slice(cut + 1).trim() }];
    });
}

function PromptEditor({ document, canWrite, onClose, onHistory }: { document: DocumentView; canWrite: boolean; onClose: () => void; onHistory: () => void }) {
    const data = document.data;
    const actions = useDocumentActions();
    const [name, setName] = useState(() => str(data.name, document.key));
    const [version, setVersion] = useState(() => str(data.version, '1.0.0'));
    const [body, setBody] = useState(() => str(data.body));
    const [variables, setVariables] = useState(() => promptVariableLines(data.variables));
    const [values, setValues] = useState<Record<string, string>>(() => {
        const declared = new Map<string, string>();
        for (const variable of Array.isArray(data.variables) ? data.variables : []) {
            if (!variable || typeof variable !== 'object') continue;
            const record = variable as Record<string, unknown>;
            const key = str(record.name ?? record.key);
            if (key) declared.set(key, str(record.default ?? record.value));
        }
        return Object.fromEntries(declared);
    });

    const build = (): Record<string, unknown> => ({ ...data, name: name.trim(), version: version.trim(), body, variables: parsePromptVariables(variables) });
    const keys = [...new Set([...promptKeys(body), ...parsePromptVariables(variables).map((variable) => variable.name)])];
    const preview = renderPrompt(body, values);

    const save = async () => {
        if (name.trim().length < 2) { toast.error('Give the prompt a name'); return; }
        try {
            await actions.put.mutateAsync({ kind: 'prompt', scope: document.scope, key: document.key, data: build() });
            toast.success('Prompt saved as a new version');
            onClose();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not save the prompt');
        }
    };

    return (
        <EditorDialog
            title={`Prompt · ${document.key}`}
            description={`Version ${document.version} in ${document.scope}. Changing the body writes a new version; older prompts stay readable.`}
            onSave={() => void save()}
            onClose={onClose}
            footer={
                <>
                    <Button type="button" variant="ghost" onClick={onHistory}><HistoryIcon /> History</Button>
                    <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                    <Button type="button" disabled={!canWrite || actions.put.isPending} onClick={() => void save()}><SaveIcon /> {actions.put.isPending ? 'Saving…' : 'Save new version'}</Button>
                </>
            }
        >
            <div className="grid gap-4">
                {!canWrite ? <Notice tone="warn" title="Read-only">Saving a prompt needs an administrator.</Notice> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                    <TextField label="Name" value={name} onChange={setName} />
                    <TextField label="Version" value={version} onChange={setVersion} hint="A label for people; the history is numbered separately." />
                </div>
                <Field label="Body" hint="Use {{name}} for a variable. A missing value is left visible in the preview.">
                    <Textarea value={body} rows={10} className="max-h-[40vh] min-h-40 resize-y font-mono text-xs" spellCheck={false} onChange={(event) => setBody(event.target.value)} />
                </Field>
                <Field label="Variables" hint="One per line: name = default. Variables used in the body are listed automatically.">
                    <Textarea value={variables} rows={4} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
                </Field>
                <section className="grid gap-2 rounded-md border p-3">
                    <p className="text-sm font-medium">Preview with values</p>
                    {keys.length ? (
                        <div className="grid gap-3 sm:grid-cols-2">
                            {keys.map((key) => (
                                <TextField key={key} label={key} value={values[key] ?? ''} onChange={(value) => setValues((current) => ({ ...current, [key]: value }))} />
                            ))}
                        </div>
                    ) : <p className="text-xs text-muted-foreground">This prompt has no variables.</p>}
                    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{preview}</pre>
                </section>
                <p className="text-xs text-muted-foreground">Tip: Ctrl/Cmd+S saves a new version.</p>
            </div>
        </EditorDialog>
    );
}

export function PromptsTab({ scope, canWrite }: { scope: string; canWrite: boolean }) {
    const [editing, setEditing] = useState<DocumentView | null>(null);
    const [history, setHistory] = useState<DocumentView | null>(null);
    const documents = useDocuments('prompt', scope);
    return (
        <>
            <DocumentGrid
                kind="prompt"
                scope={scope}
                canWrite={canWrite}
                icon={<MessageSquareTextIcon />}
                emptyTitle="No prompts yet"
                emptyBody="A prompt is a body with variables and a version history. Preview it with real values before an agent uses it."
                createLabel="New prompt"
                summary={(document) => (
                    <div className="grid gap-2">
                        <p className="line-clamp-2 font-mono text-xs">{str(document.data.body).slice(0, 160) || 'No body yet.'}</p>
                        <div className="flex flex-wrap gap-1">
                            <Badge variant="secondary">{str(document.data.version, '1.0.0')}</Badge>
                            <Badge variant="secondary">{promptKeys(str(document.data.body)).length} variables</Badge>
                        </div>
                    </div>
                )}
                onOpen={setEditing}
                onHistory={setHistory}
                onCreated={setEditing}
            />
            {editing ? <PromptEditor key={`${editing.id}-${editing.version}`} document={editing} canWrite={canWrite} onClose={() => setEditing(null)} onHistory={() => setHistory(editing)} /> : null}
            {history ? (
                <VersionHistoryDialog address={{ kind: 'prompt', scope: history.scope, key: history.key }} current={(documents.data?.documents ?? []).find((entry) => entry.key === history.key)?.data ?? history.data} canWrite={canWrite} onClose={() => setHistory(null)} />
            ) : null}
        </>
    );
}

