/**
 * Agent documentation: pick a harness (saved or built-in) and the project it runs in, read what the agent can do,
 * and take the page away as Markdown or HTML. The generation itself is pure (lib/agent-docs.ts).
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DownloadIcon, FileTextIcon, RefreshCwIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent } from '@n0safe-labs/ui/components/shadcn/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { ListSkeleton, Notice, PageHeader, SelectField, toast } from '@/components/app/kit';
import { Markdown } from '@/components/assistant/markdown';
import { AgentDocDiffView, AgentDocView } from '@/components/agent-docs/doc-view';
import { orpc } from '@/lib/api';
import type { AgentDoc, AgentDocMcpServer, AgentDocProject, AgentDocRuntime, AgentDocSetting } from '@/lib/agent-docs';
import { BUILTIN_HARNESSES, agentDocFileName, compareAgentDocs, generateAgentDoc, renderAgentDocHtml, renderAgentDocMarkdown } from '@/lib/agent-docs';
import { useAuth } from '@/lib/auth';
import { downloadText, str } from '@/lib/studio';
import { harnessSpecSchema, type HarnessSpec } from '@agent-platform/api-contracts';

const RUNTIME_FEATURE_ORDER = ['docker', 'git', 'shell', 'browser', 'lsp', 'mcp', 'steering', 'pause', 'checkpoints', 'canary', 'warmPool', 'draining', 'kubernetes', 'ssh', 'deterministicClock'];

/** Reduce the runtime endpoint's booleans to the names the page prints. Unknown keys are kept, ordered after the known ones. */
function runtimeAbilities(value: unknown): AgentDocRuntime {
    const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    const trueFeatures = Object.entries(record)
        .filter(([, flag]) => flag === true)
        .map(([name]) => name);
    const available = [...trueFeatures].sort((a, b) => {
        const left = RUNTIME_FEATURE_ORDER.indexOf(a);
        const right = RUNTIME_FEATURE_ORDER.indexOf(b);
        return (left === -1 ? 999 : left) - (right === -1 ? 999 : right) || a.localeCompare(b);
    });
    const rawUnavailable = record.unavailable;
    const unavailable = rawUnavailable && typeof rawUnavailable === 'object'
        ? Object.entries(rawUnavailable as Record<string, unknown>).map(([name, reason]) => ({ name, reason: String(reason) }))
        : [];
    return {
        name: str(record.detail) ? `${str(record.runtime, 'runtime')} · ${str(record.detail)}` : str(record.runtime, 'runtime'),
        available,
        unavailable,
    };
}

function projectFromOption(option: { value: string; label: string; hint?: string } | undefined): AgentDocProject | null {
    if (!option) return null;
    return { id: option.value, label: option.label, platformName: option.hint || option.value.split(':')[0] || 'Project' };
}

function parseHarness(data: Record<string, unknown>): HarnessSpec | null {
    const parsed = harnessSpecSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
}

export function AgentDocsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember } = useAuth();
    const ready = mounted && isMember;
    const [projectValue, setProjectValue] = useState('');
    const [harnessValue, setHarnessValue] = useState(`builtin:${BUILTIN_HARNESSES[0]!.key}`);
    const [compareValue, setCompareValue] = useState('');

    const scope = projectValue || 'global';
    const settings = useQuery({ ...orpc.settings.overview.queryOptions({ input: { scope } }), enabled: ready });
    const documents = useQuery({ ...orpc.documents.list.queryOptions({ input: { kind: 'harness' } }), enabled: ready });
    const skills = useQuery({ ...orpc.documents.list.queryOptions({ input: { kind: 'skill', scope } }), enabled: ready });
    const mcp = useQuery({ ...orpc.mcp.list.queryOptions({ input: {} }), enabled: ready, retry: false });
    const runtime = useQuery({ ...orpc.agentJobs.runtimeCapabilities.queryOptions({ input: {} }), enabled: ready, retry: false });

    const projectOptions = settings.data?.projects ?? [];
    const project = useMemo(() => projectFromOption(projectOptions.find((option) => option.value === projectValue)), [projectOptions, projectValue]);

    const savedDocs = useMemo(() => {
        return (documents.data?.documents ?? []).flatMap((document) => {
            if (document.scope !== 'global' && document.scope !== scope) return [];
            const spec = parseHarness(document.data);
            return spec ? [{ value: `doc:${document.scope}:${document.key}`, label: `${spec.name}${document.scope === 'global' ? ' · organisation' : ''}`, spec }] : [];
        });
    }, [documents.data, scope]);

    const harnessOptions = useMemo(
        () => [
            ...BUILTIN_HARNESSES.map((builtin) => ({ value: `builtin:${builtin.key}`, label: builtin.label, spec: builtin.spec })),
            ...savedDocs,
        ],
        [savedDocs],
    );
    const selected = harnessOptions.find((option) => option.value === harnessValue) ?? harnessOptions[0]!;
    const compare = harnessOptions.find((option) => option.value === compareValue && option.value !== selected.value) ?? null;

    const docSettings: AgentDocSetting[] = useMemo(() => {
        return (settings.data?.groups ?? []).flatMap((group) =>
            group.settings.map((setting) => ({ key: setting.key, label: setting.label, group: group.name, value: setting.value, source: setting.source })),
        );
    }, [settings.data]);

    const docSkills = useMemo(
        () => (skills.data?.documents ?? []).map((document) => ({ key: document.key, name: str(document.data.name, document.key), description: str(document.data.description) })),
        [skills.data],
    );
    const docMcp: AgentDocMcpServer[] = useMemo(
        () => (mcp.data?.servers ?? []).map((server) => ({ name: server.name, url: server.url, enabled: server.enabled })),
        [mcp.data],
    );
    const runtimeInfo = useMemo(() => (runtime.data ? runtimeAbilities(runtime.data) : null), [runtime.data]);

    const doc: AgentDoc = useMemo(
        () =>
            generateAgentDoc({
                harness: selected.spec,
                project,
                scope,
                runtime: runtimeInfo,
                skills: docSkills,
                mcp: docMcp,
                settings: docSettings,
            }),
        [selected.spec, project, scope, runtimeInfo, docSkills, docMcp, docSettings],
    );
    const markdown = useMemo(() => renderAgentDocMarkdown(doc), [doc]);
    const html = useMemo(() => renderAgentDocHtml(doc), [doc]);
    const diff = useMemo(() => (compare ? compareAgentDocs(selected.spec, compare.spec) : null), [selected.spec, compare]);

    const copy = (text: string, what: string) => {
        navigator.clipboard?.writeText(text).then(
            () => toast.success(`${what} copied`),
            () => toast.error('Could not copy'),
        );
    };
    const exportActions = (
        <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => copy(markdown, 'Markdown')}>Copy Markdown</Button>
            <Button size="sm" variant="outline" onClick={() => copy(html, 'HTML')}>Copy HTML</Button>
            <Button size="sm" variant="outline" onClick={() => downloadText(agentDocFileName(doc, 'md'), markdown)}><DownloadIcon />Markdown</Button>
            <Button size="sm" variant="outline" onClick={() => downloadText(agentDocFileName(doc, 'html'), html, 'text/html;charset=utf-8')}><DownloadIcon />HTML</Button>
        </div>
    );

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Agent documentation"
                description="Pick a harness and a project, then read what the agent can do, what it needs, how it is bounded and what it reads. The page is generated from the harness spec and the project's own settings; export it as Markdown or HTML."
                actions={<Badge variant="outline"><FileTextIcon />Generated</Badge>}
            />

            <Card>
                <CardContent className="grid gap-4 md:grid-cols-3">
                    <SelectField
                        label="Project"
                        hint="Its policy settings, skills and MCP servers are documented with the harness."
                        value={projectValue}
                        onChange={(value) => setProjectValue(String(value))}
                        options={[{ value: '', label: 'Organisation (all projects)' }, ...projectOptions.map((option) => ({ value: option.value, label: option.hint ? `${option.hint} · ${option.label}` : option.label }))]}
                        placeholder="Organisation"
                    />
                    <SelectField
                        label="Harness"
                        hint="Saved harness documents in this scope, or one of the built-ins."
                        value={selected.value}
                        onChange={(value) => setHarnessValue(String(value))}
                        options={harnessOptions.map((option) => ({ value: option.value, label: option.label }))}
                        disabled={!harnessOptions.length}
                    />
                    <SelectField
                        label="Compare with"
                        hint="Optional: list what changed between the two harnesses."
                        value={compareValue}
                        onChange={(value) => setCompareValue(String(value))}
                        options={harnessOptions.filter((option) => option.value !== selected.value).map((option) => ({ value: option.value, label: option.label }))}
                        clearLabel="Nothing"
                    />
                </CardContent>
            </Card>

            {!ready || settings.isLoading || documents.isLoading ? <ListSkeleton rows={3} /> : (
                <>
                    {settings.isError ? <Notice tone="err" title="Could not read the project settings">{settings.error.message} The document is generated without them.</Notice> : null}
                    {mcp.isError ? <Notice tone="warn" title="Could not read the MCP servers">{mcp.error.message} The MCP section is empty.</Notice> : null}
                    {runtime.isError ? <Notice tone="warn" title="The runtime did not answer">{runtime.error.message} Capabilities are shown as unknown.</Notice> : null}
                    {!settings.isLoading && !projectOptions.length ? <Notice tone="info" title="No project is listed">The code host lists no project yet, so the document uses the organisation scope.</Notice> : null}

                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                        <p className="text-sm text-muted-foreground">
                            {savedDocs.length ? `${savedDocs.length} saved harness${savedDocs.length === 1 ? '' : 'es'} in scope ${scope}` : `No saved harness in scope ${scope}; the built-ins are always available.`}
                        </p>
                        <div className="flex flex-wrap gap-2">
                            {exportActions}
                            <Button size="sm" variant="ghost" onClick={() => { void documents.refetch(); void settings.refetch(); void runtime.refetch(); }}><RefreshCwIcon />Refresh</Button>
                        </div>
                    </div>

                    <Tabs defaultValue="page">
                        <TabsList variant="line" aria-label="Documentation sections">
                            <TabsTrigger value="page">Page</TabsTrigger>
                            <TabsTrigger value="markdown">Markdown</TabsTrigger>
                            <TabsTrigger value="diff" disabled={!compare}>Compare</TabsTrigger>
                        </TabsList>
                        <TabsContent value="page"><AgentDocView doc={doc} /></TabsContent>
                        <TabsContent value="markdown">
                            <Card><CardContent className="pt-4"><Markdown text={markdown} /></CardContent></Card>
                        </TabsContent>
                        <TabsContent value="diff">
                            {diff && compare ? <AgentDocDiffView diff={diff} from={selected.label} to={compare.label} /> : <Notice tone="info" title="Pick a second harness">Choose one in "Compare with" to see what changed.</Notice>}
                        </TabsContent>
                    </Tabs>
                </>
            )}
        </div>
    );
}
