import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRightIcon, PackageSearchIcon, RocketIcon, ShieldCheckIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import {
    DEPENDENCY_QUEUE_UNAVAILABLE,
    dependencyUpgradesFromCommits,
    postmortemDraft,
    promotionBoard,
    type IncidentCluster,
    type ReleaseCommit,
    type ReleaseTrain,
} from '@/lib/releases';
import { CopyTextButton, DownloadTextButton, ExternalLink, filePart, ReleaseSection, SeverityBadge } from './shared';

const STATUS_LABEL = {
    ready: { label: 'Ready to promote', tone: 'ok' as const },
    waiting: { label: 'Waiting for evidence', tone: 'warn' as const },
    blocked: { label: 'Blocked', tone: 'err' as const },
    'not-connected': { label: 'Not connected', tone: 'plain' as const },
};

const TONE_CLASS = {
    ok: 'border-success/40 text-success',
    warn: 'border-warning/40 text-warning',
    err: 'border-destructive/40 text-destructive',
    plain: '',
};

export function IncidentSection({ incidents }: { incidents: IncidentCluster[] }) {
    const [picked, setPicked] = useState<string | null>(null);
    const selected = incidents.find((incident) => incident.key === picked) ?? incidents[0] ?? null;
    const postmortem = selected ? postmortemDraft(selected, selected.lastAt) : '';

    return (
        <ReleaseSection
            id="release-incidents"
            title="Incident center"
            description="Recent failed and timed-out jobs, clustered by cause, repository and model. A cluster is somewhere to look, not a diagnosis."
            action={selected ? <SeverityBadge severity={selected.severity} /> : null}
        >
            {!incidents.length ? (
                <EmptyState icon={<ShieldCheckIcon />} title="No recent incident cluster">Nothing failed or timed out in the loaded jobs.</EmptyState>
            ) : (
                <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
                    <ul className="grid list-none content-start gap-1.5 p-0" aria-label="Incident clusters">
                        {incidents.map((incident) => {
                            const active = incident.key === selected?.key;
                            return (
                                <li key={incident.key}>
                                    <button
                                        type="button"
                                        aria-current={active ? 'true' : undefined}
                                        onClick={() => setPicked(incident.key)}
                                        className={`grid w-full gap-1 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'}`}
                                    >
                                        <span className="flex flex-wrap items-center gap-2">
                                            <TriangleAlertIcon className="size-3.5 text-warning" aria-hidden="true" />
                                            <span className="min-w-0 flex-1 truncate font-medium">{incident.failureKind}</span>
                                            <Badge variant="secondary">{incident.count}</Badge>
                                        </span>
                                        <span className="truncate text-xs text-muted-foreground">{incident.repository} · {incident.model}</span>
                                        <span className="text-xs text-muted-foreground">Last {relativeTime(incident.lastAt)}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>

                    {selected ? (
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                    {selected.failureKind}
                                    <SeverityBadge severity={selected.severity} />
                                    <Badge variant="outline">{selected.count} job{selected.count === 1 ? '' : 's'}</Badge>
                                </CardTitle>
                                <CardDescription>
                                    {selected.repository} · model {selected.model} · {relativeTime(selected.firstAt)} to {relativeTime(selected.lastAt)}
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="grid gap-4">
                                <section className="grid gap-2">
                                    <h3 className="text-sm font-medium">Timeline</h3>
                                    <ol className="grid gap-1.5 border-l pl-3">
                                        {selected.timeline.map((event) => (
                                            <li key={`${event.jobId}-${event.at}`} className="grid gap-0.5 text-xs">
                                                <span className="flex flex-wrap items-center gap-2">
                                                    <span className="font-medium">{event.label}</span>
                                                    <span className="text-muted-foreground" title={event.at}>{relativeTime(event.at)}</span>
                                                </span>
                                                <Link to="/jobs/$jobId" params={{ jobId: event.jobId }} className="w-fit underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{event.ref}</Link>
                                            </li>
                                        ))}
                                    </ol>
                                </section>

                                <section className="grid gap-1">
                                    <h3 className="text-sm font-medium">Probable cause from the recorded messages</h3>
                                    <p className="text-xs text-muted-foreground">{selected.probableCause ?? 'No failure message was recorded. Open the job events before writing a cause.'}</p>
                                </section>

                                <section className="grid gap-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <h3 className="text-sm font-medium">Postmortem draft</h3>
                                        <div className="flex flex-wrap gap-2">
                                            <CopyTextButton text={postmortem} label="Copy draft" />
                                            <DownloadTextButton filename={`${filePart(selected.repository)}-${filePart(selected.failureKind)}-postmortem.md`} text={postmortem} label="Download" />
                                        </div>
                                    </div>
                                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-sans text-xs leading-relaxed">{postmortem}</pre>
                                    <p className="text-xs text-muted-foreground">The draft is generated from the cluster. It is not published and has TODO sections for a person to complete.</p>
                                </section>
                            </CardContent>
                        </Card>
                    ) : null}
                </div>
            )}
        </ReleaseSection>
    );
}

export function PromotionSection({ train }: { train: ReleaseTrain | null }) {
    const board = promotionBoard(train);
    return (
        <ReleaseSection
            id="release-promotion"
            title="Environment promotion"
            description="Dev to staging to production, with the evidence the train provides. Approvals are placeholders; no deployment is triggered from this page."
            action={<Badge variant="outline">no deployment connected</Badge>}
        >
            <div className="grid gap-3 md:grid-cols-3">
                {board.map((column) => (
                    <Card key={column.environment}>
                        <CardHeader className="pb-2">
                            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                {column.title}
                                <Badge variant="outline" className={TONE_CLASS[STATUS_LABEL[column.status].tone]}>{STATUS_LABEL[column.status].label}</Badge>
                            </CardTitle>
                            <CardDescription>{column.evidence}</CardDescription>
                        </CardHeader>
                        <CardContent className="grid gap-2">
                            {column.approvals.length ? (
                                <>
                                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Approval placeholders</h3>
                                    {column.approvals.map((approval) => (
                                        <Button key={approval.role} type="button" variant="outline" size="sm" disabled title="No approval workflow is connected">
                                            <RocketIcon className="size-3.5" aria-hidden="true" />
                                            {approval.label}
                                        </Button>
                                    ))}
                                </>
                            ) : (
                                <p className="text-xs text-muted-foreground">No approval gate in this simulation.</p>
                            )}
                            {column.environment === 'production' ? <p className="text-xs text-muted-foreground">Production promotion remains a manual, outside-this-page action.</p> : null}
                        </CardContent>
                    </Card>
                ))}
            </div>
        </ReleaseSection>
    );
}

export function DependencySection({ repository, commits, loading, error }: { repository: string | null; commits: ReadonlyArray<ReleaseCommit>; loading: boolean; error: string | null }) {
    const upgrades = dependencyUpgradesFromCommits(commits);
    return (
        <ReleaseSection
            id="release-dependencies"
            title="Dependency upgrade queue"
            description="Package updates found in recent commit messages. There is no dependency inventory API, so this is evidence, not a complete outdated or vulnerable report."
            action={<Badge variant="outline">{repository ?? 'no repository'}</Badge>}
        >
            {!repository ? (
                <EmptyState icon={<PackageSearchIcon />} title="No repository selected">Choose a release train to look for dependency commits.</EmptyState>
            ) : loading ? (
                <ListSkeleton rows={2} />
            ) : null}
            {upgrades.length ? (
                <div className="grid gap-2">
                    {upgrades.map((upgrade) => (
                        <div key={`${upgrade.sha}-${upgrade.packageName}`} className="flex flex-wrap items-center gap-2 rounded-md border p-2.5 text-sm">
                            <PackageSearchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                            <span className="font-medium break-all">{upgrade.packageName}</span>
                            <span className="flex items-center gap-1 font-mono text-xs text-muted-foreground">{upgrade.from}<ArrowRightIcon className="size-3" aria-hidden="true" />{upgrade.to}</span>
                            <Badge variant={upgrade.bump === 'major' ? 'destructive' : 'secondary'} className="capitalize">{upgrade.bump}</Badge>
                            <span className="min-w-0 flex-1 text-xs text-muted-foreground break-all">{upgrade.repository}</span>
                            {upgrade.url ? <ExternalLink href={upgrade.url}>{upgrade.sha}</ExternalLink> : <code className="text-xs">{upgrade.sha}</code>}
                        </div>
                    ))}
                    <p className="text-xs text-muted-foreground">{DEPENDENCY_QUEUE_UNAVAILABLE}</p>
                </div>
            ) : repository && !loading ? (
                <Notice tone="info" title="Dependency queue unavailable">{error ? `Recent commits could not be read: ${error}. ` : ''}{DEPENDENCY_QUEUE_UNAVAILABLE}</Notice>
            ) : null}
        </ReleaseSection>
    );
}
