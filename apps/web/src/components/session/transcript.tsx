import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownIcon, ChevronDownIcon, ChevronUpIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, CircleHelpIcon, CircleXIcon, RadioIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { jobQuestion, openAssistant } from '@/lib/assistant';
import { FAILURE_LABEL, TERMINAL_STATES } from '@/lib/format';
import { filterByMode, itemDomId, toBlocks, toolDomId, VIEW_MODES, type Block, type ViewMode } from '@/lib/job-view';
import { type Session } from '@/lib/session';
import { firstRowOfTurn, scrollToRow, stackRows, turnAnchors, turnAt, windowFor } from '@/lib/transcript-window';
import { cn } from '@/lib/utils';
import { TranscriptMinimap } from './minimap';
import { PresentCard } from './present-card';
import { RetryDialog } from './retry-dialog';
import { ToolGroup } from './tool-call';
import { ChangeRow, ReadsGroup } from './tool-blocks';
import { AnswerBox, Assistant, NoticeRow, PhaseDivider, Questions, Reasoning, TaskPrompt } from './transcript-parts';
import type { TranscriptController } from './transcript-controller';
import type { AccessRequest, JobDetail } from './use-job-session';

const reducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

const blockAt = (block: Block): string => {
    if (block.kind === 'item' || block.kind === 'phase') return block.item.at;
    if (block.kind === 'change') return block.tool.startedAt;
    return block.tools[0]?.startedAt ?? '';
};

const blockDomId = (block: Block): string => {
    if (block.kind === 'change') return toolDomId(block.tool.id);
    if (block.kind === 'item' || block.kind === 'phase') return itemDomId(block.item);
    return block.tools[0] ? toolDomId(block.tools[0].id) : '';
};

/** The block that owns a DOM id, including a tool inside a grouped row. -1 when this lens hides it. */
function rowOfDomId(blocks: readonly Block[], id: string): number {
    return blocks.findIndex((block) => blockDomId(block) === id || (block.kind === 'tools' || block.kind === 'reads' ? block.tools.some((tool) => toolDomId(tool.id) === id) : false));
}

/**
 * The conversation: a toolbar (view, search, errors, follow-live) over a windowed scroller. Only the rows around the
 * viewport are in the DOM, so a 5k-event session scrolls without long tasks; measured heights replace the estimate as rows
 * settle. A sticky header names the current turn and jumps to another one.
 */
export function Transcript({ job, session, live, accessRequests, controller, loading = false, className }: { job: JobDetail; session: Session; live: boolean; accessRequests: AccessRequest[]; controller: TranscriptController; loading?: boolean; className?: string }) {
    const { mode, query, follow, expand, focus, errors, errorAt, matches, matchAt } = controller;
    const [atBottom, setAtBottom] = useState(true);
    const [viewport, setViewport] = useState({ top: 0, height: 600 });
    const [measure, setMeasure] = useState(0);
    const scroller = useRef<HTMLDivElement>(null);
    const inner = useRef<HTMLDivElement>(null);
    const stick = useRef(true);
    const heights = useRef(new Map<string, number>());
    const offsetsRef = useRef<number[]>([]);

    const visible = useMemo(() => filterByMode(session.items, mode), [session.items, mode]);
    const blocks = useMemo(() => toBlocks(visible), [visible]);
    const keys = useMemo(() => blocks.map((block) => block.key), [blocks]);
    const { offsets, sizes, total } = useMemo(() => stackRows(keys, heights.current), [keys, measure]);
    offsetsRef.current = offsets;
    const viewWindow = windowFor(offsets, sizes, total, viewport.top, viewport.height, 4);
    const prompt = session.task ?? job.prompt;
    const promptShown = (mode === 'all' || mode === 'messages');

    const turns = session.turns;
    const anchors = useMemo(() => turnAnchors(turns), [turns]);
    const turnOf = useMemo(() => {
        const map = new Map<string, string>();
        for (const block of blocks) {
            const id = turnAt(turns, blockAt(block));
            if (id) map.set(block.key, id);
        }
        return map;
    }, [blocks, turns]);
    const currentTurnId = turnOf.get(keys[viewWindow.start] ?? '') ?? null;
    const currentTurn = anchors.find((entry) => entry.id === currentTurnId) ?? null;

    const lastQuestions = [...session.items].reverse().find((item) => item.kind === 'questions');
    const waiting = job.state === 'WAITING_FOR_INPUT';
    const pendingAccess = accessRequests.some((request) => request.status === 'pending');
    const askNow = waiting && !pendingAccess;
    const last = session.items.at(-1);
    const streaming = live && last?.kind === 'text';
    const endedReason = job.failureMessage ?? (job.state === 'CANCELLED' ? 'The job was cancelled.' : job.state === 'TIMED_OUT' ? 'The job timed out.' : null);
    const finished = TERMINAL_STATES.includes(job.state);
    const focusId = focus?.id ?? null;

    // Measure only the rows that are in the DOM this frame; a changed height re-stacks once, not on every scroll.
    useLayoutEffect(() => {
        const root = inner.current;
        if (!root) return;
        const anchor = viewWindow.start;
        const before = offsetsRef.current[anchor] ?? 0;
        let changed = false;
        const measureNode = (node: HTMLElement) => {
            const key = node.dataset.rowKey;
            if (!key) return;
            const height = node.getBoundingClientRect().height;
            if (height > 0 && Math.abs((heights.current.get(key) ?? 0) - height) > 0.5) {
                heights.current.set(key, height);
                changed = true;
            }
        };
        const nodes = [...root.querySelectorAll<HTMLElement>('[data-row-key]')];
        for (const node of nodes) measureNode(node);
        if (changed) {
            // Rows above the anchor grew: keep the same row under the reader's eyes instead of jumping.
            const after = stackRows(keys, heights.current).offsets[anchor] ?? before;
            const el = scroller.current;
            if (el && after !== before) el.scrollTop += after - before;
            setMeasure((value) => value + 1);
        }
        // Expanded tool details, code blocks and images can grow after the first layout pass; re-stack when they do.
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver((entries) => {
            let resized = false;
            for (const entry of entries) {
                const node = entry.target as HTMLElement;
                const key = node.dataset.rowKey;
                if (!key) continue;
                const height = entry.contentRect.height;
                if (height > 0 && Math.abs((heights.current.get(key) ?? 0) - height) > 0.5) {
                    heights.current.set(key, height);
                    resized = true;
                }
            }
            if (resized) setMeasure((value) => value + 1);
        });
        for (const node of nodes) observer.observe(node);
        return () => observer.disconnect();
    }, [keys.length, viewWindow.start, viewWindow.end]);

    // The scroller reports its own height (side panel, window resize) and the scroll position that picks the window.
    useEffect(() => {
        const el = scroller.current;
        if (!el) return;
        const read = () => setViewport({ top: el.scrollTop, height: el.clientHeight });
        read();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(read);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Follow-live (or a reader who never left the bottom) stays at the newest row as blocks and heights arrive.
    useEffect(() => {
        const el = scroller.current;
        if (el && stick.current) el.scrollTop = el.scrollHeight;
    }, [blocks.length, total]);

    useEffect(() => {
        if (live) stick.current = follow;
    }, [follow, live]);

    const onScroll = () => {
        const el = scroller.current;
        if (!el) return;
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        stick.current = near;
        setAtBottom(near);
        setViewport({ top: el.scrollTop, height: el.clientHeight });
        if (live && near !== follow) controller.setFollow(near);
    };
    const jump = () => {
        const el = scroller.current;
        if (!el) return;
        stick.current = true;
        if (live) controller.setFollow(true);
        el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    };
    const goToRow = (index: number) => {
        const el = scroller.current;
        if (!el || index < 0) return;
        stick.current = false;
        el.scrollTo({ top: scrollToRow(offsetsRef.current, index), behavior: reducedMotion() ? 'auto' : 'smooth' });
    };

    // A jump from j/k, search, Files or a turn picker scrolls the virtual window instead of hunting for a DOM node.
    useEffect(() => {
        if (!focus) return;
        stick.current = false;
        const go = () => goToRow(rowOfDomId(blocks, focus.id));
        const timers = [setTimeout(go, 40), setTimeout(go, 220)];
        return () => timers.forEach(clearTimeout);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focus]);

    const empty = !loading && !session.items.length;
    const renderBlock = (block: Block) => {
        if (block.kind === 'reads') return <ReadsGroup key={block.key} tools={block.tools} expand={expand} focusId={focusId} query={query} />;
        if (block.kind === 'tools') return <ToolGroup key={block.key} tools={block.tools} expand={expand} focusId={focusId} query={query} />;
        if (block.kind === 'change') return <ChangeRow key={block.key} tool={block.tool} expand={expand} focusId={focusId} query={query} />;
        if (block.kind === 'phase') {
            const domId = itemDomId(block.item);
            return <PhaseDivider key={block.key} item={block.item} phase={block.phase} requests={accessRequests} focused={focusId === domId} domId={domId} />;
        }
        const { item } = block;
        const domId = itemDomId(item);
        const focused = focusId === domId;
        if (item.kind === 'text') return <Assistant key={item.key} text={item.text} at={item.at} streaming={streaming && item === last} query={query} focused={focused} domId={domId} collapsible={item !== last} />;
        if (item.kind === 'reasoning') return <Reasoning key={item.key} text={item.text} live={live && item === last} query={query} focused={focused} domId={domId} />;
        if (item.kind === 'questions') return <div key={item.key} id={domId} className="scroll-mt-16"><Questions questions={item.questions} form={item.form} answered={item.answered} jobId={job.id} ask={askNow && item === lastQuestions && !item.answered} /></div>;
        if (item.kind === 'present') return <div key={item.key} id={domId} className={cn('scroll-mt-16 rounded-lg', focused && 'ring-2 ring-primary')}><PresentCard card={item.card} /></div>;
        return item.kind === 'notice' ? <NoticeRow key={item.key} item={item} requests={accessRequests} query={query} focused={focused} domId={domId} /> : null;
    };

    return (
        <div className={cn('relative flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card', className)}>
            <div className="flex flex-wrap items-center gap-2 border-b p-2">
                <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(value) => { if (value) controller.setMode(value as ViewMode); }} aria-label="Show in the transcript">
                    {VIEW_MODES.map((entry) => (
                        <ToggleGroupItem key={entry.id} value={entry.id}>
                            {entry.label}
                            {entry.id === 'errors' && errors.length ? <span className="ml-1 rounded-full bg-destructive/15 px-1.5 text-[10px] font-medium text-destructive tabular-nums">{errors.length}</span> : null}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
                <div className="relative min-w-40 flex-1">
                    <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input
                        ref={controller.searchRef}
                        className="h-8 pl-7 pr-24"
                        type="search"
                        placeholder="Search this session  ( / )"
                        aria-label="Search this session"
                        value={query}
                        onChange={(event) => controller.setQuery(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                controller.nextMatch(event.shiftKey ? -1 : 1);
                            } else if (event.key === 'Escape') {
                                controller.setQuery('');
                                event.currentTarget.blur();
                            }
                        }}
                    />
                    {query.trim() ? (
                        <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 text-[11px] text-muted-foreground" role="status">
                            <span className="px-1 tabular-nums">{matches.length ? `${matchAt >= 0 ? matchAt + 1 : 0}/${matches.length}` : 'No match'}</span>
                            <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous match" disabled={!matches.length} onClick={() => controller.nextMatch(-1)}><ChevronUpIcon /></Button>
                            <Button type="button" size="icon-xs" variant="ghost" aria-label="Next match" disabled={!matches.length} onClick={() => controller.nextMatch(1)}><ChevronDownIcon /></Button>
                        </span>
                    ) : null}
                </div>
                {errors.length ? (
                    <span className="flex items-center gap-0.5">
                        <Button size="sm" variant="outline" className="text-destructive" onClick={() => controller.nextError(1)} title="Next error (j)">
                            <TriangleAlertIcon />{errors.length} error{errors.length === 1 ? '' : 's'}{errorAt >= 0 ? <span className="tabular-nums text-muted-foreground"> · {errorAt + 1}/{errors.length}</span> : null}
                        </Button>
                        <Button size="icon-sm" variant="outline" aria-label="Previous error (k)" title="Previous error (k)" onClick={() => controller.nextError(-1)}><ChevronUpIcon /></Button>
                    </span>
                ) : null}
                {live ? (
                    <Button size="sm" variant={follow ? 'secondary' : 'outline'} aria-pressed={follow} onClick={() => { controller.setFollow(!follow); if (!follow) jump(); }} title="Follow live (f)">
                        <RadioIcon className={cn(follow && 'text-info')} />Follow live
                    </Button>
                ) : null}
                <Button size="icon-sm" variant="outline" aria-label="Expand all tool details" title="Expand all tool details" onClick={() => controller.expandAll(true)}><ChevronsUpDownIcon /></Button>
                <Button size="icon-sm" variant="outline" aria-label="Collapse all tool details" title="Collapse all tool details" onClick={() => controller.expandAll(false)}><ChevronsDownUpIcon /></Button>
            </div>

            <div ref={scroller} onScroll={onScroll} role="log" aria-label="Agent session transcript" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-thin outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {/* One shrinkable column: a wide code block or table scrolls inside itself, never the whole chat sideways. */}
                <div ref={inner} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 p-4">
                    {anchors.length ? (
                        <div className="sticky top-0 z-10 -mx-4 -mt-4 flex items-center gap-2 border-b bg-background/95 px-4 py-1.5 backdrop-blur">
                            <label className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground" htmlFor="transcript-turn">Turn</label>
                            <select
                                id="transcript-turn"
                                className="h-7 min-w-0 flex-1 rounded-md border bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                value={currentTurnId ?? ''}
                                onChange={(event) => goToRow(firstRowOfTurn(keys, turnOf, event.target.value))}
                                aria-label="Jump to a turn"
                            >
                                {anchors.map((anchor) => <option key={anchor.id} value={anchor.id}>{anchor.label}{anchor.endAt ? ` · ${new Date(anchor.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}</option>)}
                            </select>
                            <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{currentTurn ? currentTurn.label : ''}</span>
                            <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{viewWindow.start + 1}–{viewWindow.end} / {blocks.length}</span>
                        </div>
                    ) : null}

                    {loading ? (
                        <div className="grid gap-3" role="status" aria-label="Loading the session">
                            <Skeleton className="ml-auto h-16 w-3/4" />
                            <Skeleton className="h-6 w-1/2" />
                            <Skeleton className="h-24 w-full" />
                            <Skeleton className="h-6 w-2/3" />
                        </div>
                    ) : null}
                    {!loading && promptShown ? <TaskPrompt prompt={prompt} title={job.issueTitle ?? `Work on ${job.sourceRef}`} /> : null}

                    <div className="relative" data-window-start={viewWindow.start} data-window-end={viewWindow.end}>
                        {viewWindow.start > 0 ? <div aria-hidden="true" style={{ height: offsets[viewWindow.start] ?? 0 }} /> : null}
                        {blocks.slice(viewWindow.start, viewWindow.end).map((block) => (
                            <div key={block.key} data-row-key={block.key} className="pb-3">
                                {renderBlock(block)}
                            </div>
                        ))}
                        {viewWindow.end < blocks.length ? (
                            <div aria-hidden="true" style={{ height: Math.max(0, total - ((offsets[viewWindow.end - 1] ?? 0) + (sizes[viewWindow.end - 1] ?? 0))) }} />
                        ) : null}
                    </div>

                    {!loading && !visible.length && session.items.length ? (
                        <p className="py-6 text-center text-sm text-muted-foreground">{mode === 'errors' ? 'No errors in this session.' : 'Nothing to show in this view.'}</p>
                    ) : null}
                    {empty && live ? (
                        <div className="grid gap-2" role="status">
                            <p className="flex items-center gap-2 text-sm text-muted-foreground"><span className="size-2 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-hidden="true" />Waiting for the agent’s first step…</p>
                            <Skeleton className="h-5 w-2/3" />
                            <Skeleton className="h-5 w-1/2" />
                        </div>
                    ) : null}
                    {empty && finished ? <p className="py-6 text-center text-sm text-muted-foreground">The session ended before the agent wrote anything.</p> : null}
                    {askNow && !lastQuestions ? (
                        <div className="ml-10 grid gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 text-sm">
                            <p className="flex items-center gap-2 font-medium"><CircleHelpIcon className="size-4 text-warning" aria-hidden="true" />The agent needs more information</p>
                            <p className="text-muted-foreground">It asked on the issue; its wording is in the session above. Answer here and the job continues.</p>
                            <AnswerBox jobId={job.id} />
                        </div>
                    ) : null}
                    {waiting && pendingAccess ? <p className="ml-10 text-sm text-warning" role="status">Waiting for an administrator to approve repository access.</p> : null}
                    {live && !waiting && session.items.length ? (
                        <p className="ml-10 flex items-center gap-2 text-xs text-muted-foreground" role="status">
                            <span className="size-2 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-hidden="true" />
                            Working…
                        </p>
                    ) : null}
                    {finished && endedReason && job.state !== 'SUCCEEDED' ? (
                        <div className="ml-10 flex flex-wrap items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="status">
                            <CircleXIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <p className="font-medium">{FAILURE_LABEL[job.failureKind ?? ''] ?? (job.state === 'CANCELLED' ? 'Cancelled' : 'The job did not finish')}</p>
                                <p className="break-words text-muted-foreground">{endedReason}</p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <RetryDialog jobId={job.id} size="sm" defaultFailed={job.failureMessage ?? ''} />
                                <Button size="sm" variant="outline" onClick={() => openAssistant({ prompt: jobQuestion(job) })}>Ask assistant</Button>
                            </div>
                        </div>
                    ) : null}
                </div>
            </div>

            <TranscriptMinimap items={session.items} controller={controller} />

            {!atBottom ? (
                <Button size="sm" variant="secondary" className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md" onClick={jump}>
                    <ArrowDownIcon /> {live ? 'Jump to latest' : 'Jump to end'}
                </Button>
            ) : null}
        </div>
    );
}
