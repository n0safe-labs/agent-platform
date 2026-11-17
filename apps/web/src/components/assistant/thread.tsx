import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownIcon, ChevronDownIcon, ChevronUpIcon, RadioTowerIcon, RotateCcwIcon, SearchIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { MAX_MESSAGE, actionTargets, dayKey, dayLabel, feedbackSubmission, findMessageIds, groupTurns, isRepositoryName, jobFollowUpQuestion, lastUserText, mergeMessages, messageUrl, nextFeedback, pinnedJobLabel, pollInterval, readPinnedJob, relatedJobs, rememberConversation, scopeName, visibleSuggestions, withContext, withFeedback, withPinnedJob, writePinnedJob, type Feedback, type PinnedJob, type StepView } from '@/lib/assistant';
import { readModes, writeModes, type AgentModes as AgentModeState } from '@/lib/assistant-modes';
import { permissionRows, type ObservedToolCall } from '@/lib/assistant-permissions';
import { planApprovalMessage, planFromContent, readApprovedPlans, stripPlan, writeApprovedPlan, type AgentPlan } from '@/lib/assistant-plan';
import type { SubAgent } from '@/lib/assistant-agent';
import { useAuth } from '@/lib/auth';
import { backgroundPrompt, collectBackgroundEvents, type BackgroundEvent } from '@/lib/background-events';
import { stateMeta } from '@/lib/format';
import type { PinnedMessage } from '@/lib/pins';
import { cn } from '@/lib/utils';
import { CardActionsProvider, type ProjectItem } from './cards';
import { projectUseText } from './cards/git-view-models';
import type { AssistantMessage } from './cards/types';
import { Composer, useDraft, type Place } from './composer';
import { CapabilityTour, NotReadyPanel } from './empty';
import { Citations } from './citations';
import { ModelSelector } from './model-selector';
import { NextActions } from './next-actions';
import { ReplyActions, SuggestionChips } from './message-actions';
import { RegenerateWithModelDialog } from './regenerate-dialog';
import { AssistantTurn, UserMessage } from './messages';
import { StepsGroup, Typing } from './steps';
import { InlineAgentProgress } from './inline-agents';
import { PermissionDashboard } from './permission-dashboard';
import { PlanCard } from './plan-card';
import { UsageMeter } from './usage-meter';
import { useStickToBottom } from './use-stick-bottom';
import { useApplyResult, type ThreadResult } from './use-thread-cache';
import { selectNextActions } from '@/lib/assistant-suggestions';
import { readChoice, writeChoice, type ModelChoice } from '@/lib/assistant-model';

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
    /** A search hit opened from the quick switcher: scroll to it and mark it. */
    focusMessageId?: string | null | undefined;
    /** Bumped when the person jumps to the same message again (a pinned message clicked twice). */
    focusTick?: number | undefined;
    /** Messages pinned in this conversation; the chat page owns the storage. */
    pins?: PinnedMessage[] | undefined;
    onTogglePin?: ((message: AssistantMessage) => void) | undefined;
    /** The conversation's sub-agents, shown inline with their own activity. */
    agents?: SubAgent[] | undefined;
}

/** A step that never finished (the assistant was stopped or the server restarted) is shown as interrupted, not spinning. */
const settle = (steps: Step[]): Step[] => steps.map((step) => (step.status === 'running' ? { ...step, status: 'error', error: step.error ?? 'Stopped before it finished.' } : step));

/** A quiet rule between two days of conversation; the thread never invents a date. */
function DayDivider({ iso }: { iso: string }) {
    const label = dayLabel(iso);
    if (!label) return null;
    return (
        <div className="flex items-center gap-3 py-0.5" role="separator" aria-label={label}>
            <span className="h-px flex-1 bg-border" aria-hidden="true" />
            <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{label}</span>
            <span className="h-px flex-1 bg-border" aria-hidden="true" />
        </div>
    );
}

/** Jobs the assistant started that changed while the conversation is open: the main thread's background inbox. */
function BackgroundFeed({ events, onAsk, onDismiss }: { events: BackgroundEvent[]; onAsk: (event: BackgroundEvent) => void; onDismiss: () => void }) {
    if (!events.length) return null;
    return (
        <section className="grid gap-1.5 rounded-xl border border-info/30 bg-info/5 px-2.5 py-2 text-xs" aria-label="Background work updates">
            <div className="flex items-center gap-1.5 font-medium text-info">
                <RadioTowerIcon className="size-3.5" aria-hidden="true" />
                <span className="flex-1">Background work</span>
                <button type="button" className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-background/60 hover:text-foreground" aria-label="Dismiss the background updates" onClick={onDismiss}><XIcon className="size-3" /></button>
            </div>
            <ul className="grid gap-1">
                {events.map((event) => {
                    const meta = stateMeta({ state: event.state });
                    return (
                        <li key={event.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className={cn('size-1.5 shrink-0 rounded-full', meta.tone === 'ok' ? 'bg-success' : meta.tone === 'err' ? 'bg-destructive' : meta.tone === 'warn' ? 'bg-warning' : 'bg-info')} aria-hidden="true" />
                            <span className="min-w-0 truncate font-medium text-foreground" title={event.title}>{event.title}</span>
                            <span className="text-muted-foreground">{meta.label}</span>
                            <Link to="/jobs/$jobId" params={{ jobId: event.jobId }} className="underline underline-offset-4 hover:text-foreground">Open</Link>
                            <button type="button" className="rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-background/60 hover:text-foreground" onClick={() => onAsk(event)}>Tell the assistant</button>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/** One conversation: the messages, the live work timeline, the composer. Used by the chat page and the side panel. */
export function AssistantThread({ conversationId, onConversationId, compact = false, context, autoSend, onAutoSent, focusMessageId, focusTick = 0, pins, onTogglePin, agents = [] }: AssistantThreadProps) {
    const queryClient = useQueryClient();
    const { isMember, isAdmin } = useAuth();
    const { draft, setDraft, input, fill } = useDraft(conversationId ?? 'new');
    const [scope, setScope] = useState('');
    const [modes, setModes] = useState<AgentModeState>(() => readModes(conversationId ?? 'new'));
    useEffect(() => {
        setModes(readModes(conversationId ?? 'new'));
    }, [conversationId]);
    const [approvedPlans, setApprovedPlans] = useState<string[]>(() => readApprovedPlans(conversationId ?? 'new'));
    useEffect(() => {
        setApprovedPlans(readApprovedPlans(conversationId ?? 'new'));
    }, [conversationId]);
    const changeModes = (next: AgentModeState) => {
        setModes(next);
        writeModes(conversationId ?? 'new', next);
    };
    const [choice, setChoice] = useState<ModelChoice>(() => readChoice(conversationId ?? 'new'));
    useEffect(() => {
        setChoice(readChoice(conversationId ?? 'new'));
    }, [conversationId]);
    const pickModel = (next: ModelChoice) => {
        setChoice(next);
        writeChoice(conversationId ?? 'new', next);
    };
    const [pending, setPending] = useState<string | null>(null);
    const [pinnedJob, setPinnedJob] = useState<PinnedJob | null>(() => readPinnedJob(conversationId ?? 'new'));
    const [anotherModelOpen, setAnotherModelOpen] = useState(false);
    useEffect(() => {
        setPinnedJob(readPinnedJob(conversationId ?? 'new'));
    }, [conversationId]);
    const [findOpen, setFindOpen] = useState(false);
    const [findQuery, setFindQuery] = useState('');
    const [findAt, setFindAt] = useState(-1);
    const findInput = useRef<HTMLInputElement>(null);
    const lastText = useRef('');
    const apply = useApplyResult();

    const status = useQuery({ ...orpc.assistant.status.queryOptions({ input: {} }), enabled: isMember });
    const thread = useQuery({
        ...orpc.assistant.messages.queryOptions({ input: { conversationId: conversationId ?? '' } }),
        enabled: isMember && Boolean(conversationId),
        refetchInterval: (query) => pollInterval(query.state.data?.conversation.busy),
    });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: isMember });
    // Background work this conversation started: jobs report their transitions here, like a background task in a harness.
    const linkedJobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { conversationId: conversationId ?? '', limit: 20 } }),
        enabled: isMember && Boolean(conversationId),
        refetchInterval: conversationId ? 15_000 : false,
    });
    const previousJobs = useRef<Map<string, string> | null>(null);
    const [background, setBackground] = useState<BackgroundEvent[]>([]);
    useEffect(() => {
        previousJobs.current = null;
        setBackground([]);
    }, [conversationId]);
    useEffect(() => {
        if (!linkedJobs.data) return;
        const { events, next } = collectBackgroundEvents(previousJobs.current, linkedJobs.data.jobs);
        previousJobs.current = next;
        if (events.length) setBackground((old) => [...events, ...old].slice(0, 6));
    }, [linkedJobs.data]);

    const messages = useMemo(() => (conversationId ? (thread.data?.messages ?? []) : []), [conversationId, thread.data]);
    // A blocked call is the only reason the permission dashboard keeps a trigger in the composer area.
    const blockedTools = useMemo(() => {
        const calls = messages.flatMap((message): ObservedToolCall[] => {
            if (message.role !== 'tool' || !message.tool) return [];
            const card = message.tool.card;
            return [{ name: message.tool.name, status: message.tool.status, args: message.tool.args, error: message.tool.error, card: card && card.type === 'refused' ? { type: card.type, reason: card.reason } : card ? { type: card.type } : null }];
        });
        return permissionRows(calls, { isAdmin }).filter((row) => row.blocked);
    }, [messages, isAdmin]);
    const toolsSeen = useMemo(() => new Set(messages.flatMap((message) => (message.role === 'tool' && message.tool ? [message.tool.name] : []))).size, [messages]);
    // Typed messages only: their turns carry the anchors the find bar scrolls to (tool steps live inside one turn).
    const findIds = useMemo(() => findMessageIds(messages.filter((message) => message.role !== 'tool'), findQuery), [messages, findQuery]);
    const activeFindId = findAt >= 0 ? findIds[findAt] : null;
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
                // A choice made before the first message sticks to the conversation the message created.
                if (!conversationId && (choice.provider || choice.model || choice.harness)) writeChoice(data.conversation.id, choice);
                if (!conversationId) writeModes(data.conversation.id, modes);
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
    const branch = useMutation(
        orpc.assistant.branch.mutationOptions({
            onSuccess: (data) => {
                rememberConversation(data.conversation.id);
                onConversationId(data.conversation.id);
            },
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
    const rate = (message: { id: string; feedback: Feedback | null }, clicked: Feedback) => {
        const payload = feedbackSubmission(nextFeedback(message.feedback, clicked));
        feedback.mutate({ messageId: message.id, value: payload.value });
    };

    /** The words under a thumbs-down; the thumb is already stored, this only adds why. */
    const explain = (message: { id: string }, reason: string) => {
        const payload = feedbackSubmission('down', reason);
        feedback.mutate({ messageId: message.id, value: 'down', ...(payload.reason ? { reason: payload.reason } : {}) });
    };

    const pinJob = (job: PinnedJob | null) => {
        setPinnedJob(job);
        writePinnedJob(conversationId ?? 'new', job);
    };

    const askAboutJob = (job: { id: string; title: string; sourceRef?: string | null }) => {
        const next = { id: job.id, title: job.title, sourceRef: job.sourceRef ?? null };
        pinJob(next);
        fill(jobFollowUpQuestion(next));
    };

    const submit = (raw: string, attachmentText?: string, overrides?: { planMode?: boolean }) => {
        const text = raw.trim();
        if (!text || send.isPending || busy) return;
        const withFiles = `${text}${attachmentText ?? ''}`.slice(0, MAX_MESSAGE);
        lastText.current = text;
        setDraft('');
        setPending(text);
        send.mutate({
            text: withPinnedJob(withContext(withFiles, context, !conversationId), pinnedJob).slice(0, MAX_MESSAGE),
            ...(conversationId ? { conversationId } : scope ? { scope } : {}),
            ...(choice.provider ? { provider: choice.provider } : {}),
            ...(choice.model ? { model: choice.model } : {}),
            ...(choice.harness ? { harness: choice.harness } : {}),
            autoAgents: modes.autoAgents,
            planMode: overrides?.planMode ?? modes.planMode,
        });
    };

    /** Approve a plan: it stays visible, and the conversation continues with the plan as the instruction. */
    const approvePlan = (messageId: string, plan: AgentPlan) => {
        writeApprovedPlan(conversationId ?? 'new', messageId, true);
        setApprovedPlans((ids) => (ids.includes(messageId) ? ids : [...ids, messageId]));
        submit(planApprovalMessage(plan), undefined, { planMode: false });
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

    // A new chat on a wide screen puts the caret where the person is about to type; never on a phone, where it opens the keyboard.
    useEffect(() => {
        if (conversationId || autoSend || compact) return;
        if (window.matchMedia('(min-width: 768px)').matches) input.current?.focus();
    }, [conversationId, autoSend, compact, input]);

    // Find in the conversation: Ctrl/Cmd+F, a match counter, and one scroll target per match.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
            event.preventDefault();
            setFindOpen(true);
            requestAnimationFrame(() => {
                findInput.current?.focus();
                findInput.current?.select();
            });
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    useEffect(() => {
        setFindAt(findIds.length ? 0 : -1);
    }, [findQuery, findIds.length]);
    useEffect(() => {
        if (!activeFindId) return;
        document.getElementById(`msg-${activeFindId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, [activeFindId]);
    // A hit from the quick switcher arrives before the thread has painted: look again once it has, and only once.
    const focusedOnce = useRef<string | null>(null);
    useEffect(() => {
        if (!focusMessageId) return;
        const key = `${focusMessageId}:${focusTick}`;
        if (focusedOnce.current === key) return;
        if (!messages.some((message) => message.id === focusMessageId)) return;
        focusedOnce.current = key;
        const go = () => document.getElementById(`msg-${focusMessageId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const timers = [window.setTimeout(go, 80), window.setTimeout(go, 400)];
        return () => timers.forEach((timer) => window.clearTimeout(timer));
    }, [focusMessageId, focusTick, messages.length]);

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
    const pinnedIds = useMemo(() => new Set((pins ?? []).map((pin) => pin.id)), [pins]);
    const waitingForFirstStep = (busy || send.isPending) && (!lastTurn || lastTurn.kind === 'user');

    const useProject = (item: ProjectItem) => {
        const place = rawPlaces.find((entry) => entry.platform === item.platform && entry.label === item.label);
        if (place && !conversationId) setScope(`${place.platform}:${place.id}`);
        fill(projectUseText(item));
    };
    const matchClass = (id: string) => {
        if (!findQuery.trim() || !findIds.includes(id)) return '';
        return id === activeFindId ? 'bg-warning/10 ring-2 ring-warning/40' : 'bg-warning/5';
    };
    const focusClass = (id: string) => (id === focusMessageId ? 'bg-info/5 ring-2 ring-info/40' : '');
    const permalinkFor = (id: string) => (conversationId ? messageUrl(conversationId, id) : undefined);

    return (
        <CardActionsProvider value={{ compose: fill, askAboutJob }}>
        <div className="flex h-full min-h-0 flex-col">
            <div className="relative min-h-0 flex-1">
                <div className="absolute top-2 right-2 z-20">
                    {findOpen ? (
                        <div className="flex items-center gap-1 rounded-lg border bg-background/95 p-1 shadow-sm backdrop-blur" role="search">
                            <SearchIcon className="ml-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <Input
                                ref={findInput}
                                value={findQuery}
                                onChange={(event) => setFindQuery(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        setFindAt((at) => (findIds.length ? (at + (event.shiftKey ? -1 : 1) + findIds.length) % findIds.length : -1));
                                    } else if (event.key === 'Escape') {
                                        event.preventDefault();
                                        setFindOpen(false);
                                        setFindQuery('');
                                        setFindAt(-1);
                                    }
                                }}
                                placeholder="Find in conversation"
                                aria-label="Find in conversation"
                                className="h-7 w-36 border-0 bg-transparent px-1 text-xs shadow-none focus-visible:ring-0 sm:w-44"
                            />
                            <span className="min-w-12 px-1 text-center text-[11px] text-muted-foreground tabular-nums" role="status">
                                {findQuery.trim() ? (findIds.length ? `${findAt + 1}/${findIds.length}` : 'No match') : ''}
                            </span>
                            <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous match" disabled={!findIds.length} onClick={() => setFindAt((at) => (at - 1 + findIds.length) % findIds.length)}><ChevronUpIcon /></Button>
                            <Button type="button" size="icon-xs" variant="ghost" aria-label="Next match" disabled={!findIds.length} onClick={() => setFindAt((at) => (at + 1) % findIds.length)}><ChevronDownIcon /></Button>
                            <Button type="button" size="icon-xs" variant="ghost" aria-label="Close the find bar" onClick={() => { setFindOpen(false); setFindQuery(''); setFindAt(-1); }}><XIcon /></Button>
                        </div>
                    ) : (
                        <Button type="button" size="icon-xs" variant="ghost" className="bg-background/80 shadow-xs backdrop-blur" aria-label="Find in conversation" title="Find in conversation (Ctrl+F)" onClick={() => { setFindOpen(true); requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); }); }}>
                            <SearchIcon />
                        </Button>
                    )}
                </div>
                <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain scrollbar-thin">
                    <div ref={content} className={cn('mx-auto grid w-full min-w-0 max-w-[60rem] overflow-x-hidden', compact ? 'gap-4 px-3 py-4' : 'gap-6 px-4 py-6 sm:px-6')} role="log" aria-live="polite" aria-relevant="additions text" aria-busy={busy}>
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
                            const stampOf = (entry: (typeof turns)[number] | undefined) =>
                                !entry ? '' : entry.kind === 'user' || entry.kind === 'reply' ? entry.message.createdAt : (entry.steps[0]?.message.createdAt ?? '');
                            const stamp = stampOf(turn);
                            const dayBreak = stamp && dayKey(stamp) !== dayKey(stampOf(turns[index - 1])) ? <DayDivider iso={stamp} /> : null;
                            if (turn.kind === 'user') {
                                const editable = turn.message.id === lastUserId && idle && !pending;
                                return (
                                    <Fragment key={turn.message.id}>
                                        {dayBreak}
                                        <div id={`msg-${turn.message.id}`} className={cn('scroll-mt-24 rounded-xl', matchClass(turn.message.id), focusClass(turn.message.id))}>
                                            <UserMessage
                                                content={turn.message.content}
                                                createdAt={turn.message.createdAt}
                                                permalink={permalinkFor(turn.message.id)}
                                                onBranch={conversationId ? () => branch.mutate({ messageId: turn.message.id }) : undefined}
                                                pin={onTogglePin ? { pinned: pinnedIds.has(turn.message.id), onToggle: () => onTogglePin(turn.message) } : undefined}
                                                edit={editable ? { saving: edit.isPending, error: edit.isError ? edit.error.message : null, onSave: (text) => edit.mutateAsync({ messageId: turn.message.id, text }).then(() => true, () => false) } : undefined}
                                            />
                                        </div>
                                    </Fragment>
                                );
                            }
                            if (turn.kind === 'steps') {
                                const live = busy && trailing;
                                return (
                                    <Fragment key={turn.steps[0]?.id ?? `steps-${index}`}>
                                        {dayBreak}
                                        <AssistantTurn
                                            compact={compact}
                                            before={<StepsGroup steps={live ? turn.steps : settle(turn.steps)} live={live} onStop={doStop} stopping={stop.isPending} onUseProject={useProject} compact={compact} />}
                                        />
                                    </Fragment>
                                );
                            }
                            const reply = turn.message;
                            const isLastReply = reply.id === lastReplyId;
                            const parsedPlan = planFromContent(reply.content);
                            const replyContent = parsedPlan.plan ? stripPlan(reply.content) || 'The plan is ready for your approval above.' : reply.content;
                            const chips = visibleSuggestions(reply.suggestions, { busy: !idle || Boolean(pending), latest: trailing });
                            const nextActions = selectNextActions({ content: reply.content, repository: conversationScope, jobs: relatedJobs(turn.steps.map((step) => step.message)) });
                            return (
                                <Fragment key={reply.id}>
                                    {dayBreak}
                                    <div id={`msg-${reply.id}`} className={cn('scroll-mt-24 rounded-xl', matchClass(reply.id), focusClass(reply.id))}>
                                        <AssistantTurn
                                            compact={compact}
                                            content={replyContent}
                                            messageId={reply.id}
                                            createdAt={reply.createdAt}
                                            actions={
                                                <ReplyActions
                                                    content={reply.content}
                                                    createdAt={reply.createdAt}
                                                    permalink={permalinkFor(reply.id)}
                                                    feedback={reply.feedback}
                                                    feedbackReason={reply.feedbackReason}
                                                    onFeedback={(value) => rate(reply, value)}
                                                    onReason={(reason) => explain(reply, reason)}
                                                    onRegenerate={isLastReply && idle && !pending ? () => regenerate.mutate({ conversationId: reply.conversationId }) : undefined}
                                                    onRegenerateWithModel={isLastReply && idle && !pending ? () => setAnotherModelOpen(true) : undefined}
                                                    regenerating={regenerate.isPending}
                                                    alwaysVisible={Boolean(reply.feedback)}
                                                    pinned={onTogglePin ? pinnedIds.has(reply.id) : undefined}
                                                    onPin={onTogglePin ? () => onTogglePin(reply) : undefined}
                                                    onBranch={conversationId ? () => branch.mutate({ messageId: reply.id }) : undefined}
                                                    branching={branch.isPending}
                                                />
                                            }
                                            after={
                                                <>
                                                    <Citations steps={turn.steps} />
                                                    <SuggestionChips items={chips} onPick={submit} />
                                                    {trailing && idle && !pending ? <NextActions actions={nextActions} onPrompt={submit} /> : null}
                                                </>
                                            }
                                            before={
                                                <>
                                                    {parsedPlan.plan ? <PlanCard plan={parsedPlan.plan} approved={approvedPlans.includes(reply.id)} busy={send.isPending} onApprove={(plan) => approvePlan(reply.id, plan)} /> : null}
                                                    {parsedPlan.error ? <Notice tone="warn" title="The plan could not be read">{parsedPlan.error}</Notice> : null}
                                                    {turn.steps.length ? <StepsGroup steps={settle(turn.steps)} live={false} onUseProject={useProject} compact={compact} /> : null}
                                                </>
                                            }
                                        />
                                    </div>
                                </Fragment>
                            );
                        })}
                        <BackgroundFeed events={background} onAsk={(event) => fill(backgroundPrompt(event))} onDismiss={() => setBackground([])} />
                        {conversationId ? <InlineAgentProgress agents={agents} conversationId={conversationId} /> : null}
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
                <div className="mx-auto grid w-full min-w-0 max-w-[60rem] gap-2">
                    {send.isError ? (
                        <Notice tone="err" title="The assistant could not answer">
                            {send.error.message}
                            {status.data?.reason ? <span className="mt-1 block">{status.data.reason}</span> : null}
                            <Button type="button" size="xs" variant="outline" className="mt-2" onClick={() => submit(lastText.current)}><RotateCcwIcon />Retry</Button>
                        </Notice>
                    ) : null}
                    {regenerate.isError ? <Notice tone="err" title="Could not answer again">{regenerate.error.message}</Notice> : null}
                    {pinnedJob ? (
                        <div className="flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/5 py-0.5 pr-1 pl-2.5 text-xs" role="status">
                            <span className="shrink-0 font-medium text-primary">Pinned job</span>
                            <span className="min-w-0 truncate" title={pinnedJob.id}>{pinnedJobLabel(pinnedJob)}</span>
                            <Button type="button" size="icon-xs" variant="ghost" className="size-5 shrink-0 rounded-full" aria-label="Unpin this job" onClick={() => pinJob(null)}><XIcon /></Button>
                        </div>
                    ) : null}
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
                        modes={modes}
                        onModes={changeModes}
                        modesDisabled={busy || send.isPending}
                        modelSelector={<ModelSelector storageKey={conversationId ?? 'new'} choice={choice} onChange={pickModel} effective={status.data ? { provider: status.data.provider, model: status.data.model } : null} />}
                        usage={
                            <span className="min-w-0 shrink-0 whitespace-nowrap [&_button]:shrink-0 [&_button]:whitespace-nowrap">
                                <UsageMeter conversationId={conversationId} messages={messages} agents={agents} model={status.data?.model ?? null} />
                            </span>
                        }
                        blockedTools={blockedTools}
                        toolsSeen={toolsSeen}
                    />
                    {blockedTools.length ? (
                        <div className="hidden justify-end sm:flex">
                            <PermissionDashboard messages={messages} isAdmin={isAdmin} subAgents={agents.length} />
                        </div>
                    ) : null}
                </div>
            </div>
            {conversationId ? <RegenerateWithModelDialog open={anotherModelOpen} onOpenChange={setAnotherModelOpen} conversationId={conversationId} onCreated={(id) => onConversationId(id)} /> : null}
        </div>
        </CardActionsProvider>
    );
}
