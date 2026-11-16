import { Activity, memo, useEffect, useMemo, useState } from 'react';
import {
    CheckIcon,
    ChevronRightIcon,
    CircleDotIcon,
    CircleHelpIcon,
    CircleIcon,
    FilePenLineIcon,
    FilePlusIcon,
    FileTextIcon,
    FolderOpenIcon,
    FolderSearchIcon,
    GitCompareIcon,
    ListChecksIcon,
    Loader2Icon,
    MoveRightIcon,
    PlugIcon,
    SearchIcon,
    SparklesIcon,
    TerminalIcon,
    Trash2Icon,
    WrenchIcon,
    XIcon,
} from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { duration } from '@/lib/format';
import { describeTool, groupSummary, toolKind, type Chip, type ToolKind } from '@/lib/tool-view';
import { usePersistentCount, usePersistentOpen, useStoredOpen } from '@/lib/expand-state';
import { diffStat, toolDomId } from '@/lib/job-view';
import { explainToolPrompt } from '@/lib/hitl';
import { CopyButton } from './copy-button';
import { ExplainStep } from './hitl';
import { Highlight } from './highlight';
import { richOutput } from './tool-output';
import type { ToolPart } from '@/lib/session';
import { cn } from '@/lib/utils';

/** Bumped by the toolbar: every tool detail follows `open` until the reader toggles one by hand. */
export type ExpandSignal = { open: boolean; n: number };

const PREVIEW = 3000;
const HARD_CAP = 60_000; // shortcut: a longer output is cut with a note; the full text stays copyable

export { CopyButton };

/** Long text is cut to a preview; "Show more" reveals it (up to a hard cap) so a 5 MB log cannot freeze the page. */
export function CodeBlock({ title, text, error, stateKey }: { title: string; text: string; error?: boolean; stateKey?: string }) {
    const [more, setMore] = useStoredOpen(stateKey ? `code:${stateKey}` : undefined, false);
    const limit = more ? HARD_CAP : PREVIEW;
    const cut = text.length > limit;
    return (
        <div className="min-w-0 max-w-full">
            <div className="flex items-center justify-between pb-1">
                <span className={cn('text-xs font-medium', error && 'text-destructive')}>{title}</span>
                <CopyButton text={text} label={`Copy ${title.toLowerCase()}`} />
            </div>
            <pre className={cn('session-code', error && 'border-destructive/40')} tabIndex={0}>{cut ? text.slice(0, limit) : text}</pre>
            {cut || more ? (
                <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                    {cut ? <span>{(text.length - limit).toLocaleString()} more characters{limit === HARD_CAP ? ' (not shown, copy to get all)' : ''}</span> : null}
                    {limit < HARD_CAP && cut ? <Button type="button" variant="link" size="xs" onClick={() => setMore(true)}>Show more</Button> : null}
                    {more ? <Button type="button" variant="link" size="xs" onClick={() => setMore(false)}>Show less</Button> : null}
                </div>
            ) : null}
        </div>
    );
}

/** A native <details> whose open state survives the virtualized row being unmounted. */
function PersistentDetails({ stateKey, summary, children }: { stateKey: string; summary: string; children: React.ReactNode }) {
    const [open, setOpen] = usePersistentOpen(`details:${stateKey}`, false);
    return (
        <details className="text-xs text-muted-foreground" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer">{summary}</summary>
            {children}
        </details>
    );
}

const KIND_ICON: Record<ToolKind, { Icon: typeof WrenchIcon; tone: string }> = {
    shell: { Icon: TerminalIcon, tone: 'text-foreground' },
    read: { Icon: FileTextIcon, tone: 'text-info' },
    edit: { Icon: FilePenLineIcon, tone: 'text-warning' },
    write: { Icon: FilePlusIcon, tone: 'text-warning' },
    search: { Icon: SearchIcon, tone: 'text-info' },
    find: { Icon: FolderSearchIcon, tone: 'text-info' },
    list: { Icon: FolderOpenIcon, tone: 'text-info' },
    plan: { Icon: ListChecksIcon, tone: 'text-success' },
    git: { Icon: GitCompareIcon, tone: 'text-muted-foreground' },
    delete: { Icon: Trash2Icon, tone: 'text-destructive' },
    move: { Icon: MoveRightIcon, tone: 'text-warning' },
    ask: { Icon: CircleHelpIcon, tone: 'text-warning' },
    show: { Icon: SparklesIcon, tone: 'text-info' },
    mcp: { Icon: PlugIcon, tone: 'text-muted-foreground' },
    other: { Icon: WrenchIcon, tone: 'text-muted-foreground' },
};

export const toolIcon = (name: string) => KIND_ICON[toolKind(name)].Icon;

export function prettyJson(raw?: string): string {
    if (!raw) return '';
    try {
        return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
        return raw;
    }
}

/** The one interesting value in a tool's input, so a line says what the call was about. */
export function inputSummary(raw?: string): string {
    if (!raw) return '';
    let input: Record<string, unknown> = {};
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') input = parsed as Record<string, unknown>;
    } catch {
        return raw.replace(/\s+/g, ' ').trim().slice(0, 110);
    }
    const value = [input.command, input.path, input.file_path, input.filePath, input.query, input.pattern, input.url].find((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
    return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 110);
}

export const toolFailed = (tool: ToolPart) => tool.isError || tool.status === 'denied';

function StatusIcon({ tool }: { tool: ToolPart }) {
    if (tool.status === 'running') return <Loader2Icon className="size-3.5 animate-spin text-info motion-reduce:animate-none" aria-label="Running" />;
    if (tool.status === 'stopped') return <XIcon className="size-3.5 text-muted-foreground" aria-label="Interrupted" />;
    if (toolFailed(tool)) return <XIcon className="size-3.5 text-destructive" aria-label={tool.status === 'denied' ? 'Denied' : 'Failed'} />;
    return <CheckIcon className="size-3.5 text-success" aria-label="Done" />;
}

const CHIP_TONE: Record<NonNullable<Chip['tone']>, string> = {
    ok: 'bg-success/10 text-success',
    err: 'bg-destructive/10 text-destructive',
    warn: 'bg-warning/10 text-warning',
    info: 'bg-info/10 text-info',
};

function ChipView({ chip }: { chip: Chip }) {
    return <span className={cn('shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums', chip.tone ? CHIP_TONE[chip.tone] : 'bg-muted text-muted-foreground')}>{chip.text}</span>;
}

const DIFF_LIMIT = 120;
/** Calls a group shows at once. */
const GROUP_CAP = 25;
/** Kinds whose input is shown in a form of its own above the output: the raw JSON is folded away. */
const SHOWN_ABOVE: ToolKind[] = ['shell', 'edit', 'write', 'plan'];

/** What an edit changed: the lines it removed and the lines it added, like a diff. */
function DiffView({ removed, added }: { removed: string[]; added: string[] }) {
    const row = (kind: '-' | '+', line: string, index: number) => (
        <div key={`${kind}${index}`} className={cn('flex whitespace-pre', kind === '-' ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success')}>
            <span className="w-5 shrink-0 select-none text-center opacity-70" aria-hidden="true">{kind}</span>
            <span>{line || ' '}</span>
        </div>
    );
    const more = (count: number) => (count > DIFF_LIMIT ? <div className="px-2 py-0.5 text-muted-foreground">… {count - DIFF_LIMIT} more lines</div> : null);
    return (
        <div className="min-w-0">
            <div className="pb-1 text-xs font-medium">Change</div>
            <div className="max-h-80 overflow-auto rounded-md border bg-card font-mono text-xs leading-relaxed" tabIndex={0}>
                {removed.slice(0, DIFF_LIMIT).map((line, index) => row('-', line, index))}
                {more(removed.length)}
                {added.slice(0, DIFF_LIMIT).map((line, index) => row('+', line, index))}
                {more(added.length)}
            </div>
        </div>
    );
}

function PlanView({ todos }: { todos: Array<{ text: string; status: 'pending' | 'in_progress' | 'completed' }> }) {
    return (
        <ul className="grid gap-1 text-sm" aria-label="Plan">
            {todos.map((todo, index) => (
                <li key={index} className="flex items-start gap-2">
                    {todo.status === 'completed' ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" /> : todo.status === 'in_progress' ? <CircleDotIcon className="mt-0.5 size-4 shrink-0 text-info" aria-label="In progress" /> : <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To do" />}
                    <span className={cn('min-w-0 break-words', todo.status === 'completed' && 'text-muted-foreground line-through')}>{todo.text}</span>
                </li>
            ))}
        </ul>
    );
}

/** A live "12s" next to a call that is still running; one timer per running row, none once it has finished. */
function useElapsed(startedAt: string, running: boolean): string {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!running) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [running]);
    return running ? duration(Math.max(0, now - new Date(startedAt).getTime())) : '';
}

export const ToolCall = memo(function ToolCall({ tool, expand, variant = 'row', focused = false, query }: { tool: ToolPart; expand: ExpandSignal; variant?: 'row' | 'change'; focused?: boolean; query?: string }) {
    const [open, setOpen] = usePersistentOpen(`tool:${tool.id}`, false);
    useEffect(() => {
        if (expand.n) setOpen(expand.open);
    }, [expand]);
    // A call that is the target of a jump or a search match shows what it did.
    useEffect(() => {
        if (focused && query?.trim()) setOpen(true);
    }, [focused, query]);
    const stat = variant === 'change' ? diffStat(tool) : null;
    const failed = toolFailed(tool);
    const view = describeTool(tool);
    const { Icon, tone } = KIND_ICON[view.kind];
    const detail = prettyJson(tool.input);
    const expandable = Boolean(detail || tool.output);
    // Parsing a long output only happens while the body is open; the hidden body keeps its own state through Activity.
    const rich = useMemo(() => (open ? richOutput(tool, view) : null), [open, tool, view]);
    const elapsed = useElapsed(tool.startedAt, tool.status === 'running');
    // Say what the call did; the agent's own name for the tool is still there on hover and in the details.
    // A change row shows +/- instead of the generic chips.
    const chips = variant === 'change' ? view.chips.filter((chip) => !/^[+−]/.test(chip.text) && !/ lines?$/.test(chip.text)) : view.chips;
    return (
        <Collapsible
            open={open}
            onOpenChange={setOpen}
            id={toolDomId(tool.id)}
            title={`Started ${new Date(tool.startedAt).toLocaleString()}`}
            className={cn(
                'min-w-0 max-w-full scroll-mt-16 rounded-md transition-shadow',
                variant === 'change' && 'border border-l-2 bg-card/60 ' + (failed ? 'border-l-destructive' : view.kind === 'delete' ? 'border-l-destructive/70' : 'border-l-warning/70'),
                failed && 'bg-destructive/5 ring-1 ring-destructive/30',
                focused && 'ring-2 ring-primary',
            )}
        >
            <div className="flex min-w-0 max-w-full items-center gap-0.5">
                <CollapsibleTrigger
                    disabled={!expandable}
                    title={tool.name}
                    className="flex w-full min-w-0 max-w-full flex-1 items-center gap-2 overflow-hidden rounded-md px-2 py-1 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
                >
                    <StatusIcon tool={tool} />
                    <Icon className={cn('size-3.5 shrink-0', tone)} aria-hidden="true" />
                    {view.server ? <span className="max-w-24 shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{view.server}</span> : null}
                    {/* The verb may shrink a little; the target takes what is left and is cut with an ellipsis, never wider than the row. */}
                    <span className="max-w-[40%] shrink-0 truncate font-medium">{view.verb}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"><Highlight text={view.target} query={query} /></span>
                    {stat ? <span className="shrink-0 font-mono text-[11px] tabular-nums"><span className="text-success">+{stat.additions}</span> <span className="text-destructive">−{stat.deletions}</span></span> : null}
                    {/* Chips are a bonus: they clip instead of pushing the row wider. */}
                    {chips.length ? <span className="flex min-w-0 max-w-[45%] shrink items-center gap-1 overflow-hidden">{chips.slice(0, 3).map((chip) => <ChipView key={chip.text} chip={chip} />)}</span> : null}
                    {tool.status === 'denied' ? <span className="shrink-0 text-xs text-destructive">denied</span> : null}
                    {tool.status === 'running' ? <span className="shrink-0 text-xs tabular-nums text-info">{elapsed}</span> : tool.durationMs !== undefined ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{tool.durationMs < 1000 ? `${tool.durationMs}ms` : duration(tool.durationMs)}</span> : null}
                    {expandable ? <ChevronRightIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" /> : null}
                </CollapsibleTrigger>
                <ExplainStep prompt={explainToolPrompt(tool)} />
            </div>
            <CollapsibleContent forceMount className="min-w-0 max-w-full overflow-hidden">
                <Activity mode={open ? 'visible' : 'hidden'}>
                    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-2 pb-2 pt-1">
                        {view.kind === 'shell' && view.command && !rich ? <CodeBlock title="Command" text={`$ ${view.command}`} stateKey={`${tool.id}:command`} /> : null}
                        {view.diff ? <DiffView removed={view.diff.removed} added={view.diff.added} /> : null}
                        {view.kind === 'write' && view.content ? <CodeBlock title="New file content" text={view.content} stateKey={`${tool.id}:write`} /> : null}
                        {view.todos?.length ? <PlanView todos={view.todos} /> : null}
                        {tool.isError && tool.output ? (
                            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive" role="alert">
                                <p className="font-medium">This call failed</p>
                                <p className="mt-0.5 line-clamp-3 break-words [overflow-wrap:anywhere]">{tool.output.replace(/^ERROR: /, '').split('\n')[0]}</p>
                            </div>
                        ) : null}
                        {rich ? rich : null}
                        {tool.output ? (
                            rich
                                ? (
                                    <PersistentDetails stateKey={`${tool.id}:raw-output`} summary="Raw output">
                                        <div className="pt-1"><CodeBlock title="Output" text={tool.output} stateKey={`${tool.id}:raw-output`} /></div>
                                    </PersistentDetails>
                                )
                                : <CodeBlock title={tool.isError ? 'Output · error' : 'Output'} text={tool.output} error={tool.isError} stateKey={`${tool.id}:output`} />
                        ) : null}
                        {detail ? (
                            // Commands, edits, new files and plans are shown above in their own form; the raw call stays one click away.
                            SHOWN_ABOVE.includes(view.kind)
                                ? (
                                    <PersistentDetails stateKey={`${tool.id}:raw-input`} summary={`Raw input · ${tool.name}`}>
                                        <div className="pt-1"><CodeBlock title="Input" text={detail} stateKey={`${tool.id}:raw-input`} /></div>
                                    </PersistentDetails>
                                )
                                : <CodeBlock title="Input" text={detail} stateKey={`${tool.id}:input`} />
                        ) : null}
                    </div>
                </Activity>
            </CollapsibleContent>
        </Collapsible>
    );
});

/** Consecutive tool calls read as one step: what they did, timed, and open only when it matters. */
export const ToolGroup = memo(function ToolGroup({ tools, expand, focusId, query }: { tools: ToolPart[]; expand: ExpandSignal; focusId?: string | null; query?: string }) {
    const running = tools.some((tool) => tool.status === 'running');
    const failed = tools.filter(toolFailed).length;
    const total = tools.reduce((sum, tool) => sum + (tool.durationMs ?? 0), 0);
    const groupKey = `group:${tools[0]?.id ?? 'empty'}`;
    const [open, setOpen] = usePersistentOpen(groupKey, tools.length <= 4);
    // A very long run of calls shows its latest ones; the rest is one click away, so the page never fills with hundreds of rows.
    const [shown, setShown] = usePersistentCount(`group:${tools[0]?.id ?? 'empty'}:shown`, GROUP_CAP);
    const visible = tools.length > shown ? tools.slice(-shown) : tools;
    const hidden = tools.length - visible.length;
    useEffect(() => {
        if (expand.n) setOpen(expand.open);
    }, [expand]);
    useEffect(() => {
        if (running) setOpen(true); // a call starting is news
    }, [running]);
    const holdsFocus = Boolean(focusId) && tools.some((tool) => toolDomId(tool.id) === focusId);
    useEffect(() => {
        if (holdsFocus) {
            setOpen(true);
            setShown(tools.length);
        }
    }, [holdsFocus, tools.length]);
    return (
        <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 max-w-full overflow-hidden rounded-lg border bg-card/50">
            <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRightIcon className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
                <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
                    {tools.slice(-8).map((tool) => {
                        const { Icon, tone } = KIND_ICON[toolKind(tool.name)];
                        return <Icon key={tool.id} className={cn('size-3.5', toolFailed(tool) ? 'text-destructive' : tone)} />;
                    })}
                </span>
                <span className="min-w-0 truncate font-medium text-foreground">{groupSummary(tools)}</span>
                {running ? <span className="shrink-0 text-info">working…</span> : total >= 1000 ? <span className="shrink-0">{duration(total)}</span> : null}
                {failed ? <span className="shrink-0 text-destructive">{failed} failed</span> : null}
            </CollapsibleTrigger>
            <CollapsibleContent className="min-w-0">
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-t p-1">
                    {hidden ? (
                        <Button type="button" variant="ghost" size="xs" className="justify-self-center text-muted-foreground" onClick={() => setShown(shown + GROUP_CAP)}>
                            Show {Math.min(hidden, GROUP_CAP)} earlier of {hidden}
                        </Button>
                    ) : null}
                    {visible.map((tool) => <ToolCall key={tool.id} tool={tool} expand={expand} focused={toolDomId(tool.id) === focusId} {...(query ? { query } : {})} />)}
                </div>
            </CollapsibleContent>
        </Collapsible>
    );
});
