import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BookOpenIcon, BoxesIcon, FileCode2Icon, FlaskConicalIcon, GitBranchIcon, MessageSquareTextIcon, ShieldAlertIcon, SparklesIcon, TagIcon, TestTubeIcon } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Notice, PageHeader, SelectField, Spinner } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { scopeChoices, scopeLabel } from '@/lib/studio';
import { SkillsTab, PromptsTab } from './authoring-tabs';
import { CapabilitiesTab, ExperimentsTab, TemplatesTab } from './library-tabs';
import { EvalsTab } from './evals-tab';
import { HarnessesTab } from './harnesses-tab';
import { PlaybooksTab } from './playbooks-tab';
import { WorkflowsTab } from './workflows-tab';

const TABS = [
    { id: 'playbooks', label: 'Playbooks', icon: BookOpenIcon },
    { id: 'harnesses', label: 'Harnesses', icon: SparklesIcon },
    { id: 'workflows', label: 'Workflows', icon: GitBranchIcon },
    { id: 'skills', label: 'Skills', icon: FileCode2Icon },
    { id: 'prompts', label: 'Prompts', icon: MessageSquareTextIcon },
    { id: 'templates', label: 'Templates', icon: TagIcon },
    { id: 'experiments', label: 'A/B', icon: TestTubeIcon },
    { id: 'evals', label: 'Evals', icon: FlaskConicalIcon },
    { id: 'capabilities', label: 'Capabilities', icon: ShieldAlertIcon },
] as const;

type TabId = (typeof TABS)[number]['id'];

/** The Platform Studio: playbooks plus every versioned definition the platform stores as a document. */
export function PlatformStudio({ canWrite }: { canWrite: boolean }) {
    const [tab, setTab] = useState<TabId>('playbooks');
    const [scope, setScope] = useState('global');
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    const choices = scopeChoices(scopes.data?.scopes ?? []);
    const options = [{ value: 'global', label: 'Organisation' }, ...choices.map((choice) => ({ value: choice.value, label: choice.label }))];

    return (
        <div className="grid gap-4">
            <PageHeader
                title="Platform Studio"
                description="Harnesses, workflows, skills, prompts, templates and experiments, stored as versioned documents. Playbooks keep working exactly as before."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Button variant="outline" size="sm" asChild><Link to="/runbooks">Runbooks</Link></Button>
                        <Button variant="outline" size="sm" asChild><Link to="/workflow-runs">Workflow runs</Link></Button>
                        {scopes.isLoading ? <Spinner /> : null}
                        <SelectField label="Scope" value={scope} options={options} onChange={(value) => setScope(value || 'global')} className="min-w-56" />
                    </div>
                }
            />
            <p className="text-sm text-muted-foreground">
                Showing <strong>{scopeLabel(scope, choices)}</strong>. Documents are versioned: every save keeps the old version and rollback writes a new one.
            </p>
            {scopes.isError ? <Notice tone="warn" title="Could not load project scopes">{scopes.error.message} The organisation scope still works.</Notice> : null}
            {!canWrite ? <Notice tone="info" title="Read-only">You can open, validate and simulate everything on this page. Saving needs an administrator.</Notice> : null}
            <Tabs value={tab} onValueChange={(value) => setTab(value as TabId)} className="gap-4">
                <div className="-mx-1 overflow-x-auto px-1">
                    <TabsList variant="line" aria-label="Studio sections">
                        {TABS.map((entry) => (
                            <TabsTrigger key={entry.id} value={entry.id} className="gap-1.5">
                                <entry.icon className="size-4" />
                                {entry.label}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </div>
                <TabsContent value="playbooks"><PlaybooksTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="harnesses"><HarnessesTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="workflows"><WorkflowsTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="skills"><SkillsTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="prompts"><PromptsTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="templates"><TemplatesTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="experiments"><ExperimentsTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="evals"><EvalsTab scope={scope} canWrite={canWrite} /></TabsContent>
                <TabsContent value="capabilities"><CapabilitiesTab scope={scope} /></TabsContent>
            </Tabs>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <BoxesIcon className="size-3.5" /> Documents live under <code>kind / scope / key</code>; the history is immutable.
            </p>
        </div>
    );
}
