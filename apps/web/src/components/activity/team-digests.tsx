import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BellRingIcon, SendIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { EmptyState, toast } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { fetchDigests, sendDigests } from '@/components/audit/api';

/** Per-project approval and failure digest for the activity page; admins can push it to the configured webhook. */
export function TeamDigests({ canSend }: { canSend: boolean }) {
    const [sinceHours, setSinceHours] = useState(24);
    const [project, setProject] = useState('');
    const query = useQuery({ queryKey: ['digests', sinceHours, project], queryFn: () => fetchDigests({ sinceHours, project: project.trim() || undefined }), refetchInterval: 60_000 });
    const notify = useMutation({
        mutationFn: () => sendDigests({ sinceHours, project: project.trim() || undefined }),
        onSuccess: (result) => {
            if (result.errors.length) toast.error(result.errors.join('; '));
            else toast.success(`Sent ${result.sent} digest${result.sent === 1 ? '' : 's'}`);
        },
        onError: (error) => toast.error(error.message),
    });
    const data = query.data;

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2">
                <div>
                    <CardTitle className="flex items-center gap-2">
                        <BellRingIcon className="size-4" /> Team digests
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">
                        Approvals waiting and jobs that failed, grouped by project.{data ? ` ${data.totals.projects} project${data.totals.projects === 1 ? '' : 's'}.` : ''}
                    </p>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                    <Input className="h-8 w-44" value={project} placeholder="project, e.g. github:acme/app" onChange={(event) => setProject(event.target.value)} />
                    <select className="h-8 rounded-md border bg-background px-2 text-xs" value={sinceHours} onChange={(event) => setSinceHours(Number(event.target.value))} aria-label="Digest window">
                        <option value={24}>24 hours</option>
                        <option value={72}>3 days</option>
                        <option value={168}>7 days</option>
                    </select>
                    {canSend ? (
                        <Button size="sm" variant="outline" onClick={() => notify.mutate()} disabled={notify.isPending || !data?.webhook.configured}>
                            <SendIcon /> Send
                        </Button>
                    ) : null}
                </div>
            </CardHeader>
            <CardContent>
                {query.isLoading ? (
                    <p className="text-sm text-muted-foreground">Building digests…</p>
                ) : query.isError ? (
                    <p className="text-sm text-destructive">{query.error.message}</p>
                ) : !data?.digests.length ? (
                    <EmptyState icon={<BellRingIcon />} title="Nothing needs a person">
                        No approval is waiting and no job failed in this window.
                    </EmptyState>
                ) : (
                    <div className="grid gap-3 md:grid-cols-2">
                        {data.digests.map((digest) => (
                            <div key={digest.project} className="rounded-md border p-3">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <span className="text-sm font-medium">{digest.project}</span>
                                    <span className="flex gap-1">
                                        {digest.counts.approvals ? <Badge variant="outline">{digest.counts.approvals} approval{digest.counts.approvals === 1 ? '' : 's'}</Badge> : null}
                                        {digest.counts.failures ? <Badge variant="secondary">{digest.counts.failures} failed</Badge> : null}
                                    </span>
                                </div>
                                <ul className="mt-2 grid gap-1 text-xs">
                                    {[...digest.approvals, ...digest.failures].map((entry) => (
                                        <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2">
                                            <a className="underline" href={entry.link}>
                                                {entry.title}
                                            </a>
                                            <span className="text-muted-foreground">{relativeTime(entry.at)}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                )}
                {data && !data.webhook.configured ? <p className="mt-2 text-xs text-muted-foreground">A webhook is not configured; set AGENT_TEAM_NOTIFICATIONS_WEBHOOK on the API to enable sending.</p> : null}
            </CardContent>
        </Card>
    );
}
