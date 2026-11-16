import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { LoadingButton, Notice, PageHeader, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { BotSetup } from './create-bot';
import { GithubCapabilities } from './github-capabilities';
import { GithubAutoMerge } from './github-auto-merge';
import { GithubBranchProtection } from './github-branch-protection';
import { GithubIssueTemplates } from './github-issue-templates';
import { GithubOperations } from './github-operations';
import { GithubOrganizations } from './github-organizations';
import { GitlabApprovalRules } from './gitlab-approval-rules';
import { GitlabReviews } from './gitlab-reviews';
import { GitlabPipelines } from './gitlab-pipelines';
import { JiraSprints } from './jira-sprints';
import { LinearProjects } from './linear-projects';
import { SlackThreads } from './slack-threads';
import { BitbucketPipelines } from './bitbucket-pipelines';
import { TicketAssetSync } from './ticket-asset-sync';
import { GitlabWork } from './gitlab-work';
import { JiraActions } from './jira-actions';
import { OutboundWebhooks } from './outbound-webhooks';
import { PermissionWizard } from './permission-wizard';
import { PlatformHealth } from './platform-health';
import { PlatformMirror } from './platform-mirror';
import { WorkSearch } from './work-search';
import { AssigneeCard, SpeakerCard } from './identity-cards';
import { CAPABILITY_LABEL } from './platform-grid';
import type { Platform } from './plugin-card';
import { RotateDialog } from './rotate-dialog';
import { AccessCards, BotCard, HowTo, InstallNotices } from './status-cards';
import { DeliveryLog, WebhookCard } from './webhook-card';

/** A platform that is off: say what it is for, and one button to turn it on and go straight to its setup. */
export function OffPlatform({ platform, canWrite, loading, onEnable }: { platform: Platform; canWrite: boolean; loading: boolean; onEnable: () => void }) {
    const caps = platform.provides.map((capability) => (CAPABILITY_LABEL[capability] ?? capability).toLowerCase()).join(' and ');
    return (
        <Notice tone="info" title={`${platform.name} is off`}>
            <span className="block">It is a {caps || 'platform'}. Nothing is sent to or read from it until you turn it on and give the agent an identity there.</span>
            <LoadingButton className="mt-2" size="sm" disabled={!canWrite} loading={loading} onClick={onEnable}>Turn on and set up</LoadingButton>
        </Notice>
    );
}

/** Everything about one enabled platform: its bot, how to work with it, where it works, webhook and deliveries. */
export function PlatformDetail({ platform, canWrite, banner }: { platform: Platform; canWrite: boolean; banner?: ReactNode }) {
    const queryClient = useQueryClient();
    const [creating, setCreating] = useState(false);
    const [rotating, setRotating] = useState(false);
    // What is still wrong with a bot that was just connected (permissions, webhook...): shown until the page is left.
    const [connectWarnings, setConnectWarnings] = useState<string[]>([]);
    const host = useQuery(orpc.codeHost.status.queryOptions({ input: { platform: platform.id } }));
    const refresh = () => void invalidateRouters(queryClient, 'codeHost');
    const reread = useMutation(
        orpc.codeHost.refresh.mutationOptions({
            onSuccess: (result) => {
                toast.success(`${result.repositories} ${result.repositories === 1 ? 'place' : 'places'} in ${result.installations} installation(s)`);
                refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    if (host.isLoading) return <div className="grid gap-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-44" /></div>;
    if (host.isError) {
        return (
            <Notice tone="err" title={`Cannot reach ${platform.name}`}>
                <span className="block">{host.error.message}</span>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void host.refetch()}>Retry</Button>
            </Notice>
        );
    }
    const status = host.data;
    const bot = status?.bot ?? null;
    const id = platform.id;

    return (
        <div className="grid gap-4">
            <PageHeader
                title={bot ? bot.name : `Your bot on ${platform.name}`}
                description={bot ? 'A teammate with a name. Tag it, label things for it, or assign it work.' : `Give your agent an identity on ${platform.name} so people can work with it like a teammate.`}
                actions={bot && canWrite ? <Button onClick={() => setCreating(true)}>Change bot</Button> : undefined}
            />
            {status?.warnings.length ? (
                <Notice tone="warn" title="Needs your attention">
                    {status.warnings.map((warning) => <span key={warning} className="block">{warning}</span>)}
                </Notice>
            ) : null}
            {connectWarnings.length ? (
                <Notice tone="warn" title="Connected, but check this on the bot">
                    {connectWarnings.map((warning) => <span key={warning} className="block">{warning}</span>)}
                </Notice>
            ) : null}
            {banner}
            {status ? <PlatformHealth platform={id} name={platform.name} /> : null}

            {!status || !bot ? (
                <BotSetup key={id} status={status} disabled={!canWrite} onConnected={setConnectWarnings} />
            ) : (
                <>
                    <BotCard status={status} bot={bot} canWrite={canWrite} refreshing={reread.isPending} onRefresh={() => reread.mutate({ platform: id })} onRotate={() => setRotating(true)} />
                    <InstallNotices status={status} />
                    <GithubCapabilities status={status} />
                    <GithubOperations status={status} />
                    {id === 'github' ? <GithubIssueTemplates status={status} /> : null}
                    {id === 'github' ? <GithubAutoMerge status={status} /> : null}
                    {id === 'github' ? <GithubBranchProtection status={status} /> : null}
                    {id === 'gitlab' ? <GitlabApprovalRules status={status} /> : null}
                    {id === 'jira' ? <JiraActions status={status} /> : null}
                    {id === 'jira' ? <JiraSprints status={status} /> : null}
                    {id === 'jira' ? <TicketAssetSync status={status} /> : null}
                    {id === 'gitlab' ? <TicketAssetSync status={status} /> : null}
                    {id === 'gitlab' ? <GitlabPipelines status={status} /> : null}
                    {id === 'linear' ? <LinearProjects status={status} /> : null}
                    {id === 'slack' ? <SlackThreads /> : null}
                    {id === 'bitbucket' ? <BitbucketPipelines status={status} /> : null}
                    {id === 'gitlab' ? <GitlabReviews status={status} /> : null}
                    {id === 'gitlab' ? <GitlabWork status={status} /> : null}
                    <WorkSearch />
                    <PermissionWizard />
                    <OutboundWebhooks />
                    <GithubOrganizations status={status} />
                    <PlatformMirror status={status} platform={id} />
                    {status.scopes.length === 0 ? (
                        <Notice tone="info" title="Next">
                            Enable projects under <Link to="/repositories" className="underline underline-offset-4">Projects</Link>, and link platforms to each other under <Link to="/links" className="underline underline-offset-4">Links</Link>.
                        </Notice>
                    ) : null}
                    <HowTo status={status} bot={bot} />
                    {status.canConnectAccount ? (
                        <SpeakerCard pluginId={id} pluginName={platform.name} speaksAs={bot.speaksAs} speakerLogin={bot.speakerLogin} botName={bot.name} canWrite={canWrite} onChanged={refresh} />
                    ) : null}
                    {status.canLinkAssignee ? <AssigneeCard platform={id} pluginName={platform.name} assignee={bot.assignee} botName={bot.name} canWrite={canWrite} onChanged={refresh} /> : null}
                    <AccessCards status={status} />
                    <WebhookCard platformId={id} platformName={platform.name} webhookUrl={status.webhookUrl} hint={status.webhookHint} />
                    <DeliveryLog platformId={id} />
                </>
            )}

            {rotating && status?.rotate ? (
                <RotateDialog platform={id} pluginName={platform.name} rotate={status.rotate} onClose={() => setRotating(false)} onDone={(warnings) => { setConnectWarnings(warnings); setRotating(false); }} />
            ) : null}

            <Dialog open={creating} onOpenChange={setCreating}>
                <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
                    <DialogHeader>
                        <DialogTitle>Change bot</DialogTitle>
                        <DialogDescription>Create a new bot, or connect one that already exists, and switch the platform to it. The old one keeps existing on the host until you delete it there.</DialogDescription>
                    </DialogHeader>
                    <BotSetup key={id} status={status} disabled={!canWrite} compact onConnected={(warnings) => { setConnectWarnings(warnings); setCreating(false); }} />
                </DialogContent>
            </Dialog>
        </div>
    );
}
