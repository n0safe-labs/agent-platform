import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownIcon, RotateCcwIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { MAX_MESSAGE, actionTargets, groupTurns, isRepositoryName, lastUserText, mergeMessages, nextFeedback, pollInterval, rememberConversation, scopeName, visibleSuggestions, withContext, withFeedback, type Feedback, type StepView } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { CardActionsProvider, type ProjectItem } from './cards';
import { projectUseText } from './cards/git-view-models';
import type { AssistantMessage } from './cards/types';
import { Composer, useDraft, type Place } from './composer';
import { CapabilityTour, NotReadyPanel } from './empty';
import { ReplyActions, SuggestionChips } from './message-actions';
import { AssistantTurn, UserMessage } from './messages';
import { StepsGroup, Typing } from './steps';
import { useStickToBottom } from './use-stick-bottom';
import { useApplyResult, type ThreadResult } from './use-thread-cache';

type Step = StepView<AssistantMessage>;

export interface AssistantThreadProps {
    /** The conversation shown; null starts a new one with the first message. */
    conversationId: string | null;
    /** A new conversation was created by the first message. */
    onConversationId: (id: string) => void;
    /** The side panel: tighter spacing and type. */
    compact?: boolean;
    /** What to tell the assistant about the page; sent with the first message of a new conversation only. */
    context?: string | undefined;
    /** Send this at once as a new conversation (the `?ask=` link). */
    autoSend?: string | null | undefined;
    onAutoSent?: () => void;
}

/** A step that never finished (the assistant was stopped or the server restarted) is shown as interrupted, not spinning. */
const settle = (steps: Step[]): Step[] => steps.map((step) => (step.status === 'running' ? { ...step, status: 'error', error: step.error ?? 'Stopped before it finished.' } : step));

/** One conversation: the messages, the live work timeline, the composer. Used by the chat page and the side panel. */
export function AssistantThread({ conversationId, onConversationId, compact = false, context, autoSend, onAutoSent }: AssistantThreadProps) {
    const queryClient = useQueryClient();
    const { isMember } = useAuth();
    const { draft, setDraft, input, fill } = useDraft();
    const [scope, setScope] = useState('');
    const [pending, setPending] = useState<string | null>(null);
    const lastText = useRef('');
    const apply = useApplyResult();

    const status = useQuery({ ...orpc.assistant.status.queryOptions({ input: {} }), enabled: isMember });
    const thread = useQuery({
        ...orpc.assistant.messages.queryOptions({ input: { conversationId: conversationId ?? '' } }),
        enabled: isMember && Boolean(conversationId),
        refetchInterval: (query) => pollInterval(query.state.data?.conversation.busy),
    });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: isMember });

    const messages = useMemo(() => (conversationId ? (thread.data?.messages ?? []) : []), [conversationId, thread.data]);
    const busy = Boolean(conversationId && thread.data?.conversation.busy);
    const rawPlaces = scopes.data?.scopes ?? [];
    const severalPlatforms = new Set(rawPlaces.map((place) => place.platform)).size > 1;
    const places: Place[] = rawPlaces.map((place) => ({ key: `${place.platform}:${place.id}`, label: place.label, group: severalPlatforms ? place.platformName : '' }));
    const chosenLabel = places.find((place) => place.key === scope)?.label;
    const conversationScope = scopeName(thread.data?.conversation.scope);
    const repositoryHint = [conversationScope, chosenLabel].find((name) => name && isRepositoryName(name)) ?? null;
    const ready = status.data ? status.data.ready : true;
    const notReady = status.data && !status.data.ready ? status.data : null;

    const send = useMutation(
        orpc.assistant.send.mutationOptions({
            onSuccess: (data) => {
                // The assistant now works in the background: show it as busy right away and let polling confirm.
                queryClient.setQueryData(orpc.assistant.messages.queryKey({ input: { conversationId: data.conversation.id } }), (old: { conversation: typeof data.conversation; messages: AssistantMessage[] } | undefined) => ({
                    conversation: { ...data.conversation, busy: true },
                    messages: mergeMessages(old?.messages ?? [], data.messages),
                }));
                void invalidateRouters(queryClient, 'assistant', 'agentJobs');
                rememberConversation(data.conversation.id);
                setPending(null);
                if (!conversationId) onConversationId(data.conversation.id);
            },
            onError: () => {
                setPending(null);
                setDraft((current: string) => current || lastText.current);
            },
        }),
    );

    const stop = useMutation(
        orpc.assistant.stop.mutationOptions({
            onSettled: () => void invalidateRouters(queryClient, 'assistant'),
        }),
    );
    const doStop = () => {
        if (conversationId && busy && !stop.isPending) stop.mutate({ conversationId });
    };

    const regenerate = useMutation(
        orpc.assistant.regenerate.mutationOptions({
            onSuccess: (data) => apply(data, 'regenerate', true),
        }),
    );
    const edit = useMutation(
        orpc.assistant.edit.mutationOptions({
            onSuccess: (data, variables) => apply(data, { editedId: variables.messageId }, true),
        }),
    );
    const feedback = useMutation(
        orpc.assistant.feedback.mutationOptions({
            onMutate: (variables) => {
                const key = orpc.assistant.messages.queryKey({ input: { conversationId: conversationId ?? '' } });
                queryClient.setQueryData(key, (old: ThreadResult | undefined) => (old ? { ...old, messages: withFeedback(old.messages, variables.messageId, variables.value) } : old));
            },
            onError: () => void invalidateRouters(queryClient, 'assistant'),
        }),
    );
    const idle = !busy && !send.isPending && !regenerate.isPending && !edit.isPending;
    const rate = (message: { id: string; feedback: Feedback | null }, clicked: Feedback) => feedback.mutate({ messageId: message.id, value: nextFeedback(message.feedback, clicked) });

    const submit = (raw: string) => {
        const text = raw.trim().slice(0, MAX_MESSAGE);
        if (!text || send.isPending || busy) return;
        lastText.current = text;
        setDraft('');
        setPending(text);
        send.mutate({
            text: withContext(text, context, !conversationId).slice(0, MAX_MESSAGE),
            ...(conversationId ? { conversationId } : scope ? { scope } : {}),
        });
    };

    // The `?ask=` link: send once, as soon as the session is known.
    const fired = useRef<string | null>(null);
    useEffect(() => {
        if (!autoSend || !isMember || fired.current === autoSend) return;
        fired.current = autoSend;
        onAutoSent?.();
        submit(autoSend);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoSend, isMember]);

    useEffect(() => {
        if (conversationId) rememberConversation(conversationId);
    }, [conversationId]);

    // When the assistant finishes: refresh the list (busy dot, title) and the jobs it may have started.
    const wasBusy = useRef(false);
    useEffect(() => {
        if (wasBusy.current && !busy) void invalidateRouters(queryClient, 'assistant', 'agentJobs');
        wasBusy.current = busy;
    }, [busy, queryClient]);

    // Esc stops the assistant.
    useEffect(() => {
        if (!busy) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !event.defaultPrevented) doStop();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [busy, conversationId, stop.isPending]);

    const turns = useMemo(() => groupTurns(messages), [messages]);
    const stepCount = messages.length;
    const { scroller, content, onScroll, away, jump } = useStickToBottom<HTMLDivElement, HTMLDivElement>(`${stepCount}:${pending ? 1 : 0}:${busy ? 1 : 0}`);

    const loading = Boolean(conversationId) && thread.isLoading;
    const empty = !pending && !loading && !thread.isError && (!conversationId || !messages.length);
    const lastTurn = turns[turns.length - 1];
    const { lastReplyId, lastUserId } = actionTargets(messages);
    const waitingForFirstStep = (busy || send.isPending) && (!lastTurn || lastTurn.kind === 'user');

    const useProject = (item: ProjectItem) => {
        const place = rawPlaces.find((entry) => entry.platform === item.platform && entry.label === item.label);
        if (place && !conversationId) setScope(`${place.platform}:${place.id}`);
        fill(projectUseText(item));
    };

    return (
        <CardActionsProvider value={{ compose: fill }}>
        <div className="flex h-full min-h-0 flex-col">
            <div className="relative min-h-0 flex-1">
                <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain">
                    <div ref={content} className={cn('mx-auto grid w-full max-w-[46rem]', compact ? 'gap-4 px-3 py-4' : 'gap-6 px-4 py-6 sm:px-6')} role="log" aria-live="polite" aria-relevant="additions text" aria-busy={busy}>
                        {loading ? (
                            <div className="grid gap-5" aria-label="Loading the conversation">
                                <Skeleton className="ml-auto h-9 w-2/5 rounded-2xl" />
                                <div className="flex gap-3"><Skeleton className="size-7 shrink-0 rounded-full" /><div className="grid flex-1 gap-2"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-2/3" /></div></div>
                                <Skeleton className="ml-auto h-9 w-1/3 rounded-2xl" />
                            </div>
                        ) : null}
                        {conversationId && thread.isError ? (
                            <Notice tone="err" title="Could not load this conversation">
                                {thread.error.message}
                                <Button type="button" size="xs" variant="outline" className="mt-2" onClick={() => void thread.refetch()}><RotateCcwIcon />Retry</Button>
                            </Notice>
                        ) : null}
                        {empty ? (
                            notReady ? <NotReadyPanel reason={notReady.reason} /> : <CapabilityTour project={chosenLabel} compact={compact} onPick={fill} disabled={!ready} />
                        ) : null}

                        {turns.map((turn, index) => {
                            const trailing = index === turns.length - 1;
                            if (turn.kind === 'user') {
                                const editable = turn.message.id === lastUserId && idle && !pending;
                                return (
                                    <UserMessage
                                        key={turn.message.id}
                                        content={turn.message.content}
                                        createdAt={turn.message.createdAt}
                                        edit={editable ? { saving: edit.isPending, error: edit.isError ? edit.error.message : null, onSave: (text) => edit.mutateAsync({ messageId: turn.message.id, text }).then(() => true, () => false) } : undefined}
                                    />
                                );
                            }
                            if (turn.kind === 'steps') {
                                const live = busy && trailing;
                                return (
                                    <AssistantTurn
                                        key={turn.steps[0]?.id}
                                        compact={compact}
                                        before={<StepsGroup steps={live ? turn.steps : settle(turn.steps)} live={live} onStop={doStop} stopping={stop.isPending} onUseProject={useProject} compact={compact} />}
                                    />
                                );
                            }
                            const reply = turn.message;
                            const isLastReply = reply.id === lastReplyId;
                            const chips = visibleSuggestions(reply.suggestions, { busy: !idle || Boolean(pending), latest: trailing });
                            return (
                                <AssistantTurn
                                    key={reply.id}
                                    compact={compact}
                                    content={reply.content}
                                    createdAt={reply.createdAt}
                                    actions={
                                        <ReplyActions
                                            content={reply.content}
                                            createdAt={reply.createdAt}
                                            feedback={reply.feedback}
                                            onFeedback={(value) => rate(reply, value)}
                                            onRegenerate={isLastReply && idle && !pending ? () => regenerate.mutate({ conversationId: reply.conversationId }) : undefined}
                                            regenerating={regenerate.isPending}
                                            alwaysVisible={Boolean(reply.feedback)}
                                        />
                                    }
                                    after={<SuggestionChips items={chips} onPick={submit} />}
                                    before={turn.steps.length ? <StepsGroup steps={settle(turn.steps)} live={false} onUseProject={useProject} compact={compact} /> : null}
                                />
                            );
                        })}
                        {pending ? <UserMessage content={pending} createdAt="" pending /> : null}
                        {waitingForFirstStep ? <AssistantTurn before={<Typing />} /> : null}
                    </div>
                </div>
                {away ? (
                    <Button type="button" size="sm" variant="secondary" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border shadow-md" onClick={jump}>
                        <ArrowDownIcon />Jump to latest
                    </Button>
                ) : null}
            </div>

            <div className={cn('border-t bg-background/80 backdrop-blur', compact ? 'p-3' : 'px-4 py-3 sm:px-6')}>
                <div className="mx-auto grid max-w-[46rem] gap-2">
                    {send.isError ? (
                        <Notice tone="err" title="The assistant could not answer">
                            {send.error.message}
                            {status.data?.reason ? <span className="mt-1 block">{status.data.reason}</span> : null}
                            <Button type="button" size="xs" variant="outline" className="mt-2" onClick={() => submit(lastText.current)}><RotateCcwIcon />Retry</Button>
                        </Notice>
                    ) : null}
                    {regenerate.isError ? <Notice tone="err" title="Could not answer again">{regenerate.error.message}</Notice> : null}
                    <Composer
                        draft={draft}
                        setDraft={setDraft}
                        inputRef={input}
                        fill={fill}
                        onSubmit={submit}
                        ready={ready}
                        busy={busy}
                        sending={send.isPending}
                        onStop={doStop}
                        stopping={stop.isPending}
                        recall={lastUserText(messages)}
                        compact={compact}
                        places={conversationId ? [] : places}
                        mentionPlaces={places}
                        defaultRepository={repositoryHint}
                        scope={scope}
                        onScope={setScope}
                        fixedScope={conversationId ? scopeName(thread.data?.conversation.scope) || null : null}
                        model={status.data?.ready ? status.data.model : null}
                    />
                </div>
            </div>
        </div>
        </CardActionsProvider>
    );
}
