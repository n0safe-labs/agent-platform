import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ActivityIcon, CornerDownLeftIcon, FolderGit2Icon, MessageSquareIcon, SquareIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { MAX_AGENT_TEXT, agentActivity, agentGroup, agentPlace, agentPulse, agentStateLabel, agentSummaryExcerpt, agentTiming, agentTone, validateAgentText, type SubAgent } from '@/lib/assistant-agent';
import { cn } from '@/lib/utils';
import { AgentTranscript } from './agent-transcript';

const groupHint: Record<string, string | undefined> = {
    waiting: 'Blocked until you respond.',
    done: 'Finished; the card stays for reference.',
};

/** One sub-agent: what it is, where it works, what it last did, and the actions a person needs next to the conversation. */
export function AgentCard({ agent, conversationId }: { agent: SubAgent; conversationId: string }) {
    const queryClient = useQueryClient();
    const group = agentGroup(agent);
    const timing = agentTiming(agent);
    const summary = agentSummaryExcerpt(agent);
    const place = agentPlace(agent);
    const question = agent.question?.trim() || null;
    const [messageOpen, setMessageOpen] = useState(false);
    const [message, setMessage] = useState('');
    const [answer, setAnswer] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [confirmStop, setConfirmStop] = useState(false);
    /** The transcript replaces the one-line "last activity": the last event is not the latest thinking. */
    const [hasSteps, setHasSteps] = useState(false);
    const messageRef = useRef<HTMLTextAreaElement>(null);
    const answerRef = useRef<HTMLTextAreaElement>(null);

    const key = orpc.assistant.agents.queryKey({ input: { conversationId } });
    const store = (updated: SubAgent) =>
        queryClient.setQueryData(key, (old: { agents: SubAgent[] } | undefined) =>
            old ? { agents: old.agents.map((entry) => (entry.id === updated.id ? updated : entry)) } : old,
        );
    const refresh = () => queryClient.invalidateQueries({ queryKey: key });

    useEffect(() => {
        setMessageOpen(false);
        setMessage('');
        setAnswer('');
        setError(null);
        setConfirmStop(false);
        setHasSteps(false);
    }, [agent.id]);

    const sendMessage = useMutation(
        orpc.assistant.messageAgent.mutationOptions({
            onSuccess: (data) => {
                store(data.agent);
                setMessage('');
                setMessageOpen(false);
                setError(null);
            },
            onError: (failure) => setError(failure.message),
        }),
    );
    const sendAnswer = useMutation(
        orpc.assistant.answerAgent.mutationOptions({
            onSuccess: (data) => {
                store(data.agent);
                setAnswer('');
                setError(null);
            },
            onError: (failure) => setError(failure.message),
        }),
    );
    const stop = useMutation(
        orpc.assistant.stopAgent.mutationOptions({
            onSuccess: () => {
                setConfirmStop(false);
                setError(null);
                void refresh();
            },
            onError: (failure) => {
                setConfirmStop(false);
                setError(failure.message);
            },
        }),
    );

    const submitMessage = () => {
        const problem = validateAgentText(message);
        if (problem) return setError(problem);
        if (sendMessage.isPending) return;
        setError(null);
        sendMessage.mutate({ conversationId, agentId: agent.id, text: message.trim().slice(0, MAX_AGENT_TEXT) });
    };
    const submitAnswer = () => {
        const problem = validateAgentText(answer);
        if (problem) return setError(problem);
        if (sendAnswer.isPending) return;
        setError(null);
        sendAnswer.mutate({ conversationId, agentId: agent.id, answer: answer.trim().slice(0, MAX_AGENT_TEXT) });
    };

    const focusAnswer = () => {
        setMessageOpen(false);
        requestAnimationFrame(() => answerRef.current?.focus());
    };

    return (
        <article
            className={cn(
                'group/card rounded-xl border bg-card p-2.5 transition-colors',
                group === 'waiting' && 'border-warning/40 bg-warning/5',
                group === 'active' && 'border-info/30',
                group === 'done' && 'opacity-70 hover:opacity-100',
            )}
            aria-label={`${agent.title}. ${agentStateLabel(agent)}.`}
        >
            <header className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-medium leading-5" title={agent.title}>{agent.title}</h3>
                    <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="inline-flex min-w-0 items-center gap-1">
                            <FolderGit2Icon className="size-3 shrink-0" aria-hidden="true" />
                            <span className="truncate" title={place}>{place}</span>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="whitespace-nowrap">{timing.age}</span>
                        <span aria-hidden="true">·</span>
                        <span className="whitespace-nowrap" title={group === 'done' ? 'Time it ran' : 'Time since it started'}>{timing.elapsed}</span>
                    </p>
                </div>
                <StatusBadge tone={agentTone(agent)} pulse={agentPulse(agent)} className="shrink-0 text-[11px]">{agentStateLabel(agent)}</StatusBadge>
            </header>

            {hasSteps ? null : (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
                    <ActivityIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{agentActivity(agent)}</span>
                </p>
            )}
            {summary ? <p className="mt-1 line-clamp-3 text-xs text-foreground/80">{summary}</p> : null}
            {groupHint[group] ? <p className="mt-1 text-[11px] text-muted-foreground">{groupHint[group]}</p> : null}

            <AgentTranscript conversationId={conversationId} agentId={agent.id} live={group !== 'done'} onStepsChange={setHasSteps} className="mt-2 rounded-lg border bg-background/60 px-2 py-1.5" />

            {question ? (
                <form
                    className="mt-2 grid gap-1.5 rounded-lg border border-warning/30 bg-background/70 p-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submitAnswer();
                    }}
                >
                    <p className="text-xs font-medium text-warning">It asked: <span className="font-normal text-foreground">{question}</span></p>
                    <Textarea
                        ref={answerRef}
                        value={answer}
                        onChange={(event) => setAnswer(event.target.value)}
                        placeholder="Answer the sub-agent…"
                        aria-label={`Answer ${agent.title}`}
                        rows={2}
                        maxLength={MAX_AGENT_TEXT}
                        className="min-h-0 resize-none text-xs"
                        disabled={sendAnswer.isPending}
                    />
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">{answer.length.toLocaleString('en')}/{MAX_AGENT_TEXT.toLocaleString('en')}</span>
                        <Button type="submit" size="xs" disabled={sendAnswer.isPending || !answer.trim()}><CornerDownLeftIcon />{sendAnswer.isPending ? 'Sending…' : 'Send'}</Button>
                    </div>
                </form>
            ) : null}

            {messageOpen ? (
                <form
                    className="mt-2 grid gap-1.5"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submitMessage();
                    }}
                >
                    <Textarea
                        ref={messageRef}
                        autoFocus
                        value={message}
                        onChange={(event) => setMessage(event.target.value)}
                        placeholder="Tell it what to do next…"
                        aria-label={`Message ${agent.title}`}
                        rows={2}
                        maxLength={MAX_AGENT_TEXT}
                        className="min-h-0 resize-none text-xs"
                        disabled={sendMessage.isPending}
                    />
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted-foreground">{message.length.toLocaleString('en')}/{MAX_AGENT_TEXT.toLocaleString('en')}</span>
                        <span className="flex items-center gap-1">
                            <Button type="button" size="xs" variant="ghost" onClick={() => { setMessageOpen(false); setMessage(''); }}>Cancel</Button>
                            <Button type="submit" size="xs" disabled={sendMessage.isPending || !message.trim()}><CornerDownLeftIcon />{sendMessage.isPending ? 'Sending…' : 'Send'}</Button>
                        </span>
                    </div>
                </form>
            ) : null}

            {error ? <p className="mt-1.5 text-xs text-destructive" role="alert">{error}</p> : null}

            <footer className="mt-2 flex flex-wrap items-center gap-1">
                {group !== 'done' ? (
                    <Button type="button" size="xs" variant="ghost" aria-expanded={messageOpen} onClick={() => { setMessageOpen((open) => !open); setError(null); requestAnimationFrame(() => messageRef.current?.focus()); }}>
                        <MessageSquareIcon />Message
                    </Button>
                ) : null}
                {question ? (
                    <Button type="button" size="xs" variant="ghost" onClick={focusAnswer}><CornerDownLeftIcon />Answer</Button>
                ) : null}
                {group !== 'done' ? (
                    confirmStop ? (
                        <span className="ml-auto flex items-center gap-1">
                            <Button type="button" size="xs" variant="ghost" onClick={() => setConfirmStop(false)}>Keep running</Button>
                            <Button type="button" size="xs" variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate({ conversationId, agentId: agent.id })}>
                                <SquareIcon />{stop.isPending ? 'Stopping…' : 'Stop now'}
                            </Button>
                        </span>
                    ) : (
                        <Button type="button" size="xs" variant="ghost" className="ml-auto text-muted-foreground" aria-label={`Stop ${agent.title}`} onClick={() => setConfirmStop(true)}>
                            <SquareIcon />Stop
                        </Button>
                    )
                ) : null}
            </footer>
        </article>
    );
}
