import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessagesSquareIcon, SendIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, ListSkeleton, LoadingButton, Notice, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { relativeTime } from '@/lib/format';
import { apiJson } from './plugin-api';

type Posted = { channel: string; ts: string; title: string; jobId?: string; at: string };
type Reply = { ts: string; user: string | null; bot: boolean; text: string };

/** The threads of the messages the bot posted to Slack: read the replies and answer in-thread. */
export function SlackThreads() {
    const queryClient = useQueryClient();
    const [picked, setPicked] = useState<string | null>(null);
    const [text, setText] = useState('');
    const messages = useQuery({
        queryKey: ['slack-posted-messages'],
        retry: false,
        staleTime: 15_000,
        queryFn: () => apiJson<{ ok: true; configured: boolean; channel: string | null; messages: Posted[] }>('/integrations/slack/messages'),
    });
    const parent = picked ?? (messages.data?.messages[0] ? `${messages.data.messages[0].channel}:${messages.data.messages[0].ts}` : null);
    const [channel, ts] = parent ? (parent.split(':') as [string, string]) : ['', ''];
    const thread = useQuery({
        queryKey: ['slack-thread', channel, ts],
        enabled: Boolean(messages.data?.configured && channel && ts),
        retry: false,
        queryFn: () => apiJson<{ ok: true; messages: Reply[] }>(`/integrations/slack/thread?${new URLSearchParams({ channel, ts })}`),
    });
    const reply = useMutation({
        mutationFn: (body: { text: string }) => apiJson<{ ok: true; ts: string }>('/integrations/slack/thread/reply', { method: 'POST', body: JSON.stringify({ channel, ts, ...body }) }),
        onSuccess: () => {
            toast.success('Reply posted in the thread');
            setText('');
            void queryClient.invalidateQueries({ queryKey: ['slack-thread', channel, ts] });
        },
        onError: (error) => toast.error(error.message),
    });
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><MessagesSquareIcon className="size-4" />Threads{messages.data?.messages.length ? <DataSourceBadge source="measured" detail={`${messages.data.messages.length} posted message(s) kept; the store keeps the last 20.`} /> : null}</CardTitle>
                <CardDescription>Messages the bot posted to the notice channel, their replies, and a reply of your own. Needs a bot token with chat:write and channels:history, and the bot in the channel. Only the last 20 posted messages are kept.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {messages.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : messages.isError ? (
                    <Notice tone="warn" title="Could not read the Slack messages">{messages.error.message}</Notice>
                ) : !messages.data?.configured ? (
                    <Notice tone="info" title="Slack has no bot token">Add a bot token on the Platforms page to post notices and read their threads.</Notice>
                ) : messages.data.messages.length ? (
                    <ul className="grid gap-1">
                        {messages.data.messages.map((message) => {
                            const key = `${message.channel}:${message.ts}`;
                            return (
                                <li key={key}>
                                    <button
                                        type="button"
                                        onClick={() => { setPicked(key); setText(''); }}
                                        className={`w-full rounded-md border px-2.5 py-1.5 text-left text-sm ${parent === key ? 'border-primary/50 bg-muted/50' : ''}`}
                                    >
                                        <span className="block break-words">{message.title}</span>
                                        <span className="ml-2 text-xs text-muted-foreground">{relativeTime(message.at)}{message.jobId ? ` · ${message.jobId}` : ''}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <EmptyState title="No message yet">Notices are kept once the bot posts one (the last 20).</EmptyState>
                )}
                {messages.data && messages.data.messages.length >= 20 ? <p className="text-xs text-muted-foreground">Only the last 20 posted messages are kept; older threads are not readable here.</p> : null}
                {channel && ts ? (
                    <div className="grid gap-2 rounded-md border p-2.5">
                        {thread.isLoading ? (
                            <ListSkeleton rows={2} />
                        ) : thread.isError ? (
                            <Notice tone="warn" title="Could not read the thread">{thread.error.message}</Notice>
                        ) : thread.data?.messages.length ? (
                            <ul className="grid gap-1.5">
                                {thread.data.messages.map((message) => (
                                    <li key={message.ts} className={`rounded-md px-2 py-1 text-sm ${message.bot ? 'bg-muted/60' : ''}`}>
                                        <div className="text-xs text-muted-foreground">{message.bot ? 'bot' : message.user ?? 'someone'} · {new Date(Number(message.ts.split('.')[0]) * 1000).toLocaleString()}</div>
                                        <div className="whitespace-pre-wrap">{message.text}</div>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="text-xs text-muted-foreground">This thread has no reply.</p>
                        )}
                        <Textarea aria-label="Reply in the thread" rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="Reply in the thread as the bot" />
                        <div>
                            <LoadingButton size="sm" loading={reply.isPending} disabled={!text.trim()} onClick={() => reply.mutate({ text: text.trim() })}>
                                <SendIcon />Reply
                            </LoadingButton>
                        </div>
                    </div>
                ) : null}
                {messages.data && !messages.data.channel ? <p className="text-xs text-muted-foreground">No default channel is configured: notices are not posted, so there is no thread to read.</p> : null}
            </CardContent>
        </Card>
    );
}
