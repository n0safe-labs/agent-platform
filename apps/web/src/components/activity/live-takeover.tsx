import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RadioTowerIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/**
 * Live takeover: a person writes to a running (or waiting) job and gets a clear acknowledgement. This reuses the
 * existing steering endpoint; the agent hears the note on its next coordination read, not as a live interrupt.
 */
export function LiveTakeover() {
    const { isMember } = useAuth();
    const queryClient = useQueryClient();
    const running = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { state: 'RUNNING', limit: 10 } }), enabled: isMember, refetchInterval: 30_000 });
    const waiting = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { state: 'WAITING_FOR_INPUT', limit: 10 } }), enabled: isMember, refetchInterval: 30_000 });
    const [text, setText] = useState<Record<string, string>>({});
    const [ack, setAck] = useState<Record<string, string>>({});
    const say = useMutation(
        orpc.agentJobs.steer.mutationOptions({
            onSuccess: (data, input) => {
                setAck({ ...ack, [input.jobId]: `Acknowledged ${new Date().toLocaleTimeString()}; job is ${data.job.state}. The agent reads it on its next context poll.` });
                setText({ ...text, [input.jobId]: '' });
                toast.success('Acknowledged. The agent reads it on its next context poll.');
                void invalidateRouters(queryClient, 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const jobs = [...(running.data?.jobs ?? []), ...(waiting.data?.jobs ?? [])];

    if (!isMember) return null;
    if (running.isLoading && waiting.isLoading) return null;
    if (!jobs.length) return null;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <RadioTowerIcon className="size-4" /> Live takeover
                </CardTitle>
                <p className="text-xs text-muted-foreground">Write to a running agent. It reads the note when it next asks for context; the acknowledgement shows the job state at send time.</p>
            </CardHeader>
            <CardContent className="grid gap-3">
                {jobs.length ? (
                    jobs.map((job) => (
                        <div key={job.id} className="grid gap-2 rounded-md border p-3">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <a className="text-sm font-medium underline" href={`/jobs/${job.id}`}>
                                    {job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber}`}
                                </a>
                                <Badge variant="outline">{job.state}</Badge>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <Input
                                    className="min-w-60 flex-1"
                                    value={text[job.id] ?? ''}
                                    placeholder="Steering note: what to change, what to avoid"
                                    maxLength={1000}
                                    onChange={(event) => setText({ ...text, [job.id]: event.target.value })}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' && (text[job.id] ?? '').trim()) say.mutate({ jobId: job.id, text: (text[job.id] ?? '').trim(), kind: 'note' });
                                    }}
                                />
                                <Button size="sm" disabled={!text[job.id]?.trim() || say.isPending} onClick={() => say.mutate({ jobId: job.id, text: (text[job.id] ?? '').trim(), kind: 'note' })}>
                                    Send
                                </Button>
                            </div>
                            {ack[job.id] ? (
                                <p className="text-xs text-muted-foreground" role="status">
                                    {ack[job.id]}
                                </p>
                            ) : null}
                        </div>
                    ))
                ) : (
                    <EmptyState icon={<RadioTowerIcon />} title="No job is running">Takeover is available once a job is running or waiting for input.</EmptyState>
                )}
            </CardContent>
        </Card>
    );
}
