import { useState } from 'react';
import type { ComponentType } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { LoadingButton, toast } from '@/components/app/kit';
import { AiTab } from '@/components/projects/ai-tab';
import { CapabilitiesTab } from '@/components/projects/capabilities-tab';
import { GeneralTab } from '@/components/projects/general-tab';
import { LimitsTab } from '@/components/projects/limits-tab';
import { McpTab } from '@/components/projects/mcp-tab';
import { PolicyTab } from '@/components/projects/policy-tab';
import { StandardsTab } from '@/components/projects/standards-tab';
import { TriggersTab } from '@/components/projects/triggers-tab';
import { WorkspaceTab } from '@/components/projects/workspace-tab';
import { initialDraft, type Binding, type Config, type Draft, type Platform, type Target, type TabProps } from '@/components/projects/types';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { WORKER_SIZES } from '@/lib/format';

const TABS: Array<{ id: string; label: string; Tab: ComponentType<TabProps>; readOnly?: boolean }> = [
    { id: 'general', label: 'General', Tab: GeneralTab },
    { id: 'triggers', label: 'Triggers', Tab: TriggersTab },
    { id: 'ai', label: 'AI', Tab: AiTab },
    { id: 'limits', label: 'Limits & safety', Tab: LimitsTab },
    { id: 'workspace', label: 'Workspace', Tab: WorkspaceTab },
    { id: 'mcp', label: 'MCP', Tab: McpTab },
    { id: 'capabilities', label: 'Capabilities', Tab: CapabilitiesTab, readOnly: true },
    { id: 'policy', label: 'Policy test', Tab: PolicyTab, readOnly: true },
    { id: 'standards', label: 'Standards', Tab: StandardsTab },
];

/** The project editor: one Sheet, five tabs, one Save button. Viewers see everything read-only. */
export function ProjectEditor({ where, platforms, config, binding, onClose, initialTab = 'general' }: {
    where: Target; platforms: Platform[]; config?: Config; binding?: Binding; onClose: () => void; /** Open on a specific tab, e.g. General from an empty repository state. */ initialTab?: string;
}) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const canSelf = Boolean(platforms.find((platform) => platform.id === where.platform)?.provides.includes('code-host'));
    const firstCodePlatform = platforms.find((platform) => platform.provides.includes('code-host') && platform.enabled && platform.configured)?.id ?? '';
    const [draft, setDraft] = useState<Draft>(() => initialDraft(config, binding, canSelf, firstCodePlatform));
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState(initialTab);
    const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

    const saveBinding = useMutation(orpc.bindings.save.mutationOptions());
    const removeBinding = useMutation(orpc.bindings.remove.mutationOptions());
    const upsert = useMutation(orpc.agentJobs.upsertRepository.mutationOptions());

    const roles = draft.roles;
    const reviewer = roles.includes('code_reviewer');
    const codeValid = draft.codeMode === 'self' ? canSelf : Boolean(draft.codePlugin && draft.codeRepository);
    const valid = roles.length > 0 && draft.kinds.length > 0 && (draft.actorMode === 'trusted' || draft.actors.length > 0) && codeValid;

    const save = async () => {
        setError(null);
        try {
            // The code binding first: a project that is enabled without a place to work would only refuse jobs.
            if (draft.codeMode === 'bound') {
                await saveBinding.mutateAsync({ sourcePlugin: where.platform, sourceScope: where.id, codePlugin: draft.codePlugin, codeRepository: draft.codeRepository, baseBranch: draft.codeBranch || null, enabled: true });
            } else if (binding) {
                await removeBinding.mutateAsync({ id: binding.id });
            }
            const baseBranch = draft.codeMode === 'bound' ? draft.codeBranch || undefined : where.defaultBranch ?? undefined;
            const size = WORKER_SIZES.find((entry) => entry.id === draft.size) ?? WORKER_SIZES[0];
            const sub = draft.createIssues && draft.subAgents;
            const command = draft.commentCommand.trim();
            await upsert.mutateAsync({
                sourcePlugin: where.platform,
                repositoryFullName: where.id,
                ...(baseBranch ? { baseBranch } : {}),
                // An empty command is only sent to clear one that was set.
                ...(command || config?.commentCommand ? { commentCommand: command } : {}),
                enabled: draft.enabled,
                roles,
                targetKinds: draft.kinds,
                allowMention: draft.allowMention,
                allowLabel: draft.allowLabel,
                allowAssignment: draft.allowAssignment,
                triggerOnIssueOpened: draft.onOpened,
                autoReviewPullRequests: reviewer && draft.kinds.includes('pull_request') && draft.autoReview,
                allowedActors: draft.actorMode === 'listed' ? draft.actors : [],
                requireLabels: draft.requireLabels,
                blockLabels: draft.blockLabels,
                publishDraftPr: draft.publishPr,
                createIssues: draft.createIssues,
                createSubAgents: sub,
                maxSubAgents: sub ? draft.maxSubAgents : 0,
                agentProvider: draft.provider,
                agentModel: draft.model,
                harness: draft.harness || null,
                harnessDocument: draft.harnessDocument || null,
                harnessDocumentVersion: draft.harnessDocumentVersion,
                followUp: draft.followUp,
                maxConcurrentJobs: draft.concurrency,
                dailyJobLimit: draft.daily,
                monthlyJobLimit: draft.monthly,
                allowedProviders: draft.allowedProviders,
                allowedModels: draft.allowedModels,
                allowedPaths: draft.allowedPaths,
                blockedPaths: draft.blockedPaths,
                followReplies: draft.followReplies,
                jobTimeoutSeconds: draft.timeout,
                workerCpus: size.cpus,
                workerMemoryMb: size.memoryMb,
                workerPidsLimit: draft.pids,
                instructions: draft.instructions,
                allowAccessRequests: draft.allowAccessRequests,
                autonomy: draft.autonomy,
                maxSteps: draft.maxSteps,
                toolPreset: draft.toolPreset,
                effort: draft.effort,
                mcpServers: draft.mcpServers,
            } as never);
            void invalidateRouters(queryClient, 'agentJobs', 'bindings');
            toast.success('Project saved');
            onClose();
        } catch (failure) {
            const message = failure instanceof Error ? failure.message : 'Could not save';
            setError(message);
            toast.error(message);
        }
    };

    return (
        <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
            <SheetContent className="w-full gap-0 data-[side=right]:sm:max-w-3xl">
                <SheetHeader className="border-b">
                    <SheetTitle>{where.label}</SheetTitle>
                    <SheetDescription>
                        {where.platformName} project. How the bot behaves here, and what it may touch.{canWrite ? '' : ' You can look but not change: only administrators can edit.'}
                    </SheetDescription>
                </SheetHeader>
                <Tabs value={tab} onValueChange={(value) => setTab(value)} className="min-h-0 flex-1 gap-0">
                    <div className="overflow-x-auto px-4 pt-3">
                        <TabsList>
                            {TABS.map(({ id, label }) => <TabsTrigger key={id} value={id} className="px-3">{label}</TabsTrigger>)}
                        </TabsList>
                    </div>
                    {TABS.map(({ id, Tab, readOnly }) => (
                        <TabsContent key={id} value={id} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
                            {readOnly ? (
                                <Tab draft={draft} set={set} where={where} platforms={platforms} />
                            ) : (
                                <fieldset disabled={!canWrite} className="contents">
                                    <Tab draft={draft} set={set} where={where} platforms={platforms} />
                                </fieldset>
                            )}
                        </TabsContent>
                    ))}
                </Tabs>
                <SheetFooter className="border-t">
                    {error ? (
                        <Alert variant="destructive">
                            <AlertTitle>Could not save</AlertTitle>
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {canWrite && !valid ? <span className="mr-auto text-xs text-muted-foreground">Some required choices are missing.</span> : null}
                        <Button variant="ghost" onClick={onClose}>{canWrite ? 'Cancel' : 'Close'}</Button>
                        {canWrite ? <LoadingButton loading={upsert.isPending || saveBinding.isPending || removeBinding.isPending} disabled={!valid} onClick={() => void save()}>Save project</LoadingButton> : null}
                    </div>
                </SheetFooter>
            </SheetContent>
        </Sheet>
    );
}
