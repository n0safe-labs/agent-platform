import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpIcon, AtSignIcon, BriefcaseIcon, CheckIcon, ChevronsUpDownIcon, FileIcon, FolderGit2Icon, GitPullRequestIcon, MicIcon, PaperclipIcon, SlashIcon, SquareIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Spinner, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { applyMention, charCounter, commandPreview, detectMention, expandSlash, firstPlaceholder, matchPlaces, pullRequestRef, readDraft, sendBlock, shouldSend, slashCommand, slashMatches, writeDraft } from '@/lib/assistant';
import { MAX_ATTACHMENT_CHARS, attachmentContext, formatBytes, toAttachment, validateAttachment, type Attachment } from '@/lib/assistant-attachments';
import { detectJobMention, jobMentionInsert, matchJobs } from '@/lib/job-mentions';
import { cn } from '@/lib/utils';
import { useDictation } from './use-dictation';

export interface Place {
    key: string;
    label: string;
    group: string;
}

/** The draft and its textarea, shared by the thread (tiles, project cards) and the composer (slash commands). Kept per conversation. */
export function useDraft(storageKey = 'new') {
    const [draft, setDraftState] = useState(() => readDraft(storageKey));
    const setDraft = useCallback(
        (value: string | ((current: string) => string)) =>
            setDraftState((current) => {
                const next = typeof value === 'function' ? value(current) : value;
                writeDraft(storageKey, next);
                return next;
            }),
        [storageKey],
    );
    useEffect(() => {
        setDraftState(readDraft(storageKey));
    }, [storageKey]);
    const input = useRef<HTMLTextAreaElement>(null);
    const fill = useCallback((text: string) => {
        setDraft(text);
        requestAnimationFrame(() => {
            const node = input.current;
            if (!node) return;
            node.focus();
            const hole = firstPlaceholder(text);
            if (hole) node.setSelectionRange(hole.start, hole.end);
            else node.setSelectionRange(text.length, text.length);
        });
    }, [setDraft]);
    return { draft, setDraft, input, fill };
}

function ScopePicker({ places, value, onChange }: { places: Place[]; value: string; onChange: (key: string) => void }) {
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const chosen = places.find((place) => place.key === value);
    const shown = places.filter((place) => `${place.group} ${place.label}`.toLowerCase().includes(filter.trim().toLowerCase()));
    return (
        <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setFilter(''); }}>
            <PopoverTrigger asChild>
                <button type="button" className={cn('inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', chosen ? 'border-primary/40 bg-primary/5 text-foreground' : 'text-muted-foreground')} aria-label={chosen ? `Project: ${chosen.label}. Change` : 'Pick a project (optional)'}>
                    <FolderGit2Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{chosen ? chosen.label : 'No project'}</span>
                    <ChevronsUpDownIcon className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 gap-2 p-2">
                <input
                    autoFocus
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder="Find a project…"
                    aria-label="Find a project"
                    className="h-8 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                />
                <ul className="max-h-56 overflow-y-auto" role="listbox" aria-label="Projects">
                    <li>
                        <button type="button" role="option" aria-selected={!chosen} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted" onClick={() => { onChange(''); setOpen(false); }}>
                            <XIcon className="size-3.5" aria-hidden="true" />No particular project
                        </button>
                    </li>
                    {shown.map((place) => (
                        <li key={place.key}>
                            <button type="button" role="option" aria-selected={place.key === value} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => { onChange(place.key); setOpen(false); }}>
                                <span className="min-w-0 flex-1 truncate">{place.label}</span>
                                {place.group ? <span className="shrink-0 text-xs text-muted-foreground">{place.group}</span> : null}
                                {place.key === value ? <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                            </button>
                        </li>
                    ))}
                    {!shown.length ? <li className="px-2 py-3 text-center text-xs text-muted-foreground">No project matches.</li> : null}
                </ul>
            </PopoverContent>
        </Popover>
    );
}

/** The value after `delay` ms of not changing; keeps the picker from asking the code host on every keystroke. */
function useDebounced<T>(value: T, delay = 250): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const id = window.setTimeout(() => setDebounced(value), delay);
        return () => window.clearTimeout(id);
    }, [value, delay]);
    return debounced;
}

interface PickerOption {
    key: string;
    title: string;
    hint: string;
    /** What replaces the typed `@…`, `#…` or `!…`. */
    insert: string;
    icon: 'project' | 'pull_request' | 'job';
}

export interface ComposerProps {
    draft: string;
    setDraft: (value: string) => void;
    inputRef: RefObject<HTMLTextAreaElement | null>;
    fill: (text: string) => void;
    /** The message and, when files are attached, the text they became. */
    onSubmit: (text: string, attachmentContext?: string) => void;
    ready: boolean;
    busy: boolean;
    sending: boolean;
    onStop: () => void;
    stopping: boolean;
    /** The last thing the person said, for the Up arrow. */
    recall: string | null;
    compact?: boolean | undefined;
    /** Project picker (a new conversation) or the fixed project of an existing one. */
    places: Place[];
    /** Where `@` looks (every project the person can reach, even in a conversation that already has one). */
    mentionPlaces?: Place[] | undefined;
    /** The repository `#` means when none is written before it (the conversation's or the picked project). */
    defaultRepository?: string | null | undefined;
    scope: string;
    onScope: (key: string) => void;
    fixedScope?: string | null | undefined;
    model?: string | null | undefined;
}

export function Composer({ draft, setDraft, inputRef, fill, onSubmit, ready, busy, sending, onStop, stopping, recall, compact, places, mentionPlaces = [], defaultRepository = null, scope, onScope, fixedScope, model }: ComposerProps) {
    const menuId = useId();
    const [active, setActive] = useState(0);
    const [menuClosed, setMenuClosed] = useState(false);
    const matches = slashMatches(draft);
    const menu = !menuClosed && matches && matches.length > 0 ? matches : null;
    const preview = slashCommand(draft) ? commandPreview(draft) : null;
    const [caret, setCaret] = useState(0);
    const [closedAt, setClosedAt] = useState<number | null>(null);
    const [jobsClosedAt, setJobsClosedAt] = useState<number | null>(null);
    const mention = !menu ? detectMention(draft, Math.min(caret, draft.length), defaultRepository) : null;
    const mentionOpen = mention && closedAt !== mention.start ? mention : null;
    useEffect(() => {
        if (!mention) setClosedAt(null);
    }, [mention]);
    // Pull requests come from the code host: asked after a short pause, and any failure just means no list.
    const prRepository = mentionOpen?.kind === 'pull_request' ? mentionOpen.repository : '';
    const prQuery = useDebounced(mentionOpen?.kind === 'pull_request' ? mentionOpen.query : '');
    const prs = useQuery({
        ...orpc.insights.pullRequests.queryOptions({ input: { repository: prRepository, state: 'open', limit: 10, ...(prQuery ? { query: prQuery } : {}) } }),
        enabled: Boolean(prRepository),
        retry: false,
        staleTime: 15_000,
    });
    const options: PickerOption[] = !mentionOpen
        ? []
        : mentionOpen.kind === 'project'
          ? matchPlaces(mentionPlaces, mentionOpen.query).map((place) => ({ key: place.key, title: place.label, hint: place.group, insert: place.label, icon: 'project' as const }))
          : prs.isError || prs.data?.error
            ? []
            : (prs.data?.items ?? []).slice(0, 10).map((item) => ({ key: String(item.number), title: `#${item.number} ${item.title}`, hint: item.author, insert: pullRequestRef(mentionOpen.repository, item.number), icon: 'pull_request' as const }));
    // `!` names a recent job; the list is the same one the jobs page already reads, filtered by title, id or platform reference.
    const jobMention = !menu && !mention ? detectJobMention(draft, Math.min(caret, draft.length)) : null;
    const jobOpen = jobMention && jobsClosedAt !== jobMention.start ? jobMention : null;
    useEffect(() => {
        if (!jobMention) setJobsClosedAt(null);
    }, [jobMention]);
    const jobQuery = useDebounced(jobOpen?.query ?? '');
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 20, ...(jobQuery ? { query: jobQuery.slice(0, 120) } : {}) } }),
        enabled: Boolean(jobOpen),
        retry: false,
        staleTime: 15_000,
    });
    const jobOptions: PickerOption[] = jobOpen
        ? matchJobs(jobs.data?.jobs ?? [], jobOpen.query).map((job) => ({
              key: job.id,
              title: job.issueTitle?.trim() || job.sourceRef || `Job ${job.id.slice(0, 8)}`,
              hint: job.sourceRef || job.state,
              insert: jobMentionInsert(job),
              icon: 'job' as const,
          }))
        : [];
    const picker = options.length > 0 ? options : jobOptions.length > 0 ? jobOptions : null;
    const pickTarget = mentionOpen ?? jobOpen;
    const counter = charCounter(draft.length);
    const block = sendBlock({ ready, busy, sending, length: draft.length });
    const canSend = !block && draft.trim().length > 0;
    const [dragging, setDragging] = useState(false);
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    const fileInput = useRef<HTMLInputElement>(null);

    /** Put text where the caret is (or replace the selection), then leave the caret after it. */
    const insertAtCaret = (text: string) => {
        const node = inputRef.current;
        const start = node?.selectionStart ?? draft.length;
        const end = node?.selectionEnd ?? start;
        const next = `${draft.slice(0, start)}${text}${draft.slice(end)}`;
        setDraft(next);
        setCaret(start + text.length);
        requestAnimationFrame(() => {
            const input = inputRef.current;
            if (!input) return;
            input.focus();
            input.setSelectionRange(start + text.length, start + text.length);
        });
    };

    // Dictation adds what the browser heard where the caret is; browsers without the Web Speech API never show the button.
    const dictation = useDictation((text) => insertAtCaret(`${text} `));

    /**
     * Attach files as chips: text and markdown are read in the browser (bounded), images are remembered by name and size.
     * Selected text is still inserted as it is; binary files never leave the browser.
     */
    const addFiles = async (files: FileList | File[]) => {
        const next = [...attachments];
        for (const file of Array.from(files)) {
            const check = validateAttachment(file, next.length);
            if (!check.ok) {
                toast.error(check.reason);
                continue;
            }
            let text: string | null = null;
            if (check.kind === 'text') {
                try {
                    text = await file.text();
                } catch {
                    toast.error(`${file.name} could not be read`);
                    continue;
                }
            }
            if (text !== null && text.length > MAX_ATTACHMENT_CHARS) toast.info(`${file.name} was shortened to ${MAX_ATTACHMENT_CHARS.toLocaleString('en')} characters`);
            next.push(toAttachment({ name: file.name, type: file.type, size: file.size }, text));
        }
        setAttachments(next);
    };

    const readDropped = async (files: FileList) => {
        await addFiles(files);
    };

    const removeAttachment = (name: string) => setAttachments((current) => current.filter((file) => file.name !== name));

    useEffect(() => setActive(0), [draft, caret]);
    useEffect(() => {
        if (!draft.startsWith('/')) setMenuClosed(false);
    }, [draft]);

    // Browsers without `field-sizing` need the height set by hand.
    useLayoutEffect(() => {
        const node = inputRef.current;
        if (!node || (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content'))) return;
        node.style.height = 'auto';
        node.style.height = `${Math.min(node.scrollHeight, compact ? 144 : 208)}px`;
    }, [draft, compact, inputRef]);

    const send = () => {
        if (!canSend) return;
        onSubmit(slashCommand(draft) ? expandSlash(draft) : draft, attachmentContext(attachments) || undefined);
        setAttachments([]);
    };

    const pick = (index: number) => {
        const command = menu?.[index];
        if (command) fill(command.template);
    };

    const pickMention = (index: number) => {
        const option = picker?.[index];
        if (!option || !pickTarget) return;
        const next = applyMention(draft, pickTarget, option.insert);
        setDraft(next.text);
        setCaret(next.caret);
        requestAnimationFrame(() => {
            const node = inputRef.current;
            if (!node) return;
            node.focus();
            node.setSelectionRange(next.caret, next.caret);
        });
    };

    return (
        <div className="grid min-w-0 gap-2">
            {attachments.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
                    {attachments.map((file) => (
                        <li key={`${file.name}:${file.size}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/40 py-0.5 pr-1 pl-2 text-xs">
                            <FileIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="max-w-52 truncate" title={file.name}>{file.name}</span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">{formatBytes(file.size)}</span>
                            <Button type="button" size="icon-xs" variant="ghost" className="size-5 rounded-full" aria-label={`Remove ${file.name}`} onClick={() => removeAttachment(file.name)}>
                                <XIcon />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                {fixedScope ? (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground" title="This conversation is about this project">
                        <FolderGit2Icon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{fixedScope}</span>
                    </span>
                ) : places.length ? (
                    <ScopePicker places={places} value={scope} onChange={onScope} />
                ) : null}
            </div>
            {preview ? (
                <div className="rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-xs" role="status" aria-live="polite">
                    <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                        <span className="font-mono text-foreground">/{preview.command.name}</span>
                        <span className="font-medium text-foreground">will send:</span>
                        <span className="min-w-0 break-words">{preview.text}</span>
                    </p>
                    {preview.missing.length ? <p className="mt-0.5 text-warning">Needs {preview.missing.join(', ')} · {preview.command.hint}</p> : <p className="mt-0.5 text-muted-foreground">Ready to send.</p>}
                </div>
            ) : null}
            <form
                className={cn('relative min-w-0 overflow-hidden rounded-2xl border bg-card shadow-xs transition-shadow focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40', !ready && 'opacity-70', dragging && 'border-info ring-2 ring-info/30')}
                onSubmit={(event) => {
                    event.preventDefault();
                    send();
                }}
                onDragEnter={(event) => {
                    if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes('text/plain')) return;
                    event.preventDefault();
                    setDragging(true);
                }}
                onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes('text/plain')) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'copy';
                    setDragging(true);
                }}
                onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDragging(false);
                }}
                onDrop={(event) => {
                    event.preventDefault();
                    setDragging(false);
                    if (!ready) return;
                    if (event.dataTransfer.files.length) {
                        void readDropped(event.dataTransfer.files);
                        return;
                    }
                    const text = event.dataTransfer.getData('text/plain');
                    if (text) insertAtCaret(text);
                }}
            >
                <span className={cn('pointer-events-none absolute inset-0 z-20 place-items-center rounded-2xl border-2 border-dashed border-info bg-background/90 p-4 text-center text-sm font-medium text-info', dragging ? 'grid' : 'hidden')} aria-hidden={!dragging}>
                    Drop text, markdown or image files to attach them to your message
                </span>
                {menu ? (
                    <ul id={menuId} role="listbox" aria-label="Quick commands" className="absolute right-0 bottom-full left-0 z-10 mb-2 overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg">
                        {menu.map((command, index) => (
                            <li key={command.name} role="option" aria-selected={index === active}>
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm', index === active ? 'bg-muted' : 'hover:bg-muted/60')}
                                    onMouseEnter={() => setActive(index)}
                                    onMouseDown={(event) => {
                                        event.preventDefault();
                                        pick(index);
                                    }}
                                >
                                    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><SlashIcon className="size-3" aria-hidden="true" /></span>
                                    <span className="font-mono text-[13px]">/{command.name}</span>
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{command.title}</span>
                                    <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{command.hint}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                {picker ? (
                    <ul id={`${menuId}-mention`} role="listbox" aria-label={jobOpen ? 'Jobs' : mentionOpen?.kind === 'project' ? 'Projects' : 'Pull requests'} className="absolute right-0 bottom-full left-0 z-10 mb-2 max-h-64 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg">
                        {picker.map((option, index) => (
                            <li key={option.key} role="option" aria-selected={index === active}>
                                <button
                                    type="button"
                                    tabIndex={-1}
                                    className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm', index === active ? 'bg-muted' : 'hover:bg-muted/60')}
                                    onMouseEnter={() => setActive(index)}
                                    onMouseDown={(event) => {
                                        event.preventDefault();
                                        pickMention(index);
                                    }}
                                >
                                    <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">{option.icon === 'project' ? <AtSignIcon className="size-3" aria-hidden="true" /> : option.icon === 'job' ? <BriefcaseIcon className="size-3" aria-hidden="true" /> : <GitPullRequestIcon className="size-3" aria-hidden="true" />}</span>
                                    <span className="min-w-0 flex-1 truncate">{option.title}</span>
                                    {option.hint ? <span className="shrink-0 text-xs text-muted-foreground">{option.hint}</span> : null}
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <Textarea
                    ref={inputRef}
                    rows={compact ? 1 : 2}
                    value={draft}
                    disabled={!ready}
                    placeholder={ready ? 'Describe what you want, or type / for commands…' : 'The assistant is not ready'}
                    aria-label="Message to the assistant"
                    aria-autocomplete={menu || picker ? 'list' : undefined}
                    aria-controls={menu ? menuId : picker ? `${menuId}-mention` : undefined}
                    aria-expanded={menu || picker ? true : undefined}
                    aria-invalid={counter.over || undefined}
                    className={cn('min-h-0 resize-none rounded-2xl border-0 bg-transparent px-3.5 pt-3 pb-1 shadow-none focus-visible:ring-0 dark:bg-transparent', compact ? 'max-h-36' : 'max-h-52')}
                    onChange={(event) => {
                        setDraft(event.target.value);
                        setCaret(event.target.selectionStart);
                    }}
                    onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
                    onKeyDown={(event) => {
                        if (picker && pickTarget) {
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault();
                                setActive((value) => (value + (event.key === 'ArrowDown' ? 1 : picker.length - 1)) % picker.length);
                                return;
                            }
                            if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') {
                                event.preventDefault();
                                pickMention(Math.min(active, picker.length - 1));
                                return;
                            }
                            if (event.key === 'Escape') {
                                event.preventDefault();
                                if (mentionOpen) setClosedAt(mentionOpen.start);
                                else if (jobOpen) setJobsClosedAt(jobOpen.start);
                                return;
                            }
                        }
                        if (menu) {
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault();
                                setActive((value) => (value + (event.key === 'ArrowDown' ? 1 : menu.length - 1)) % menu.length);
                                return;
                            }
                            if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') {
                                event.preventDefault();
                                pick(active);
                                return;
                            }
                            if (event.key === 'Escape') {
                                event.preventDefault();
                                setMenuClosed(true);
                                return;
                            }
                        }
                        if (event.key === 'ArrowUp' && !draft && recall && !event.shiftKey) {
                            event.preventDefault();
                            fill(recall);
                            return;
                        }
                        if (shouldSend({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing })) {
                            event.preventDefault();
                            send();
                        }
                    }}
                />
                <div className="flex min-w-0 flex-wrap items-center gap-2 px-2.5 pb-2">
                    <input
                        ref={fileInput}
                        type="file"
                        multiple
                        accept=".md,.markdown,.txt,.ts,.tsx,.js,.jsx,.json,.css,.html,.yml,.yaml,.py,.sh,.sql,.go,.rs,.java,.rb,.php,.xml,.svg,.diff,.csv,text/*,image/*"
                        className="hidden"
                        aria-hidden="true"
                        tabIndex={-1}
                        onChange={(event) => {
                            if (event.target.files) void addFiles(event.target.files);
                            event.target.value = '';
                        }}
                    />
                    <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="size-6 shrink-0"
                        aria-label="Attach text, markdown or image files"
                        title="Attach text, markdown or image files"
                        disabled={!ready}
                        onClick={() => fileInput.current?.click()}
                    >
                        <PaperclipIcon aria-hidden="true" />
                    </Button>
                    <div className="flex shrink-0 items-center gap-0.5" aria-label="Insert a symbol">
                        {(['/', '@', '#', '!'] as const).map((symbol) => (
                            <Button
                                key={symbol}
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                className="size-6 font-mono text-muted-foreground"
                                aria-label={symbol === '/' ? 'Insert a slash command' : symbol === '@' ? 'Mention a project' : symbol === '#' ? 'Reference a pull request' : 'Mention a job'}
                                title={symbol === '/' ? 'Slash commands' : symbol === '@' ? 'Mention a project' : symbol === '#' ? 'Reference a pull request' : 'Mention a job'}
                                disabled={!ready}
                                onClick={() => insertAtCaret(symbol)}
                            >
                                {symbol}
                            </Button>
                        ))}
                    </div>
                    <p className={cn('min-w-0 flex-1 truncate text-xs', block && ready ? 'text-warning' : 'text-muted-foreground')} id={`${menuId}-help`} aria-live="polite">
                        {block && ready ? block : <><kbd className="font-sans">/</kbd> commands · <kbd className="font-sans">@</kbd> project · <kbd className="font-sans">#</kbd> pull request · <kbd className="font-sans">!</kbd> job · Enter to send<span className="hidden sm:inline"> · Shift+Enter for a new line</span><span className="hidden lg:inline"> · drop files</span>{model ? <span className="hidden xl:inline"> · {model}</span> : null}</>}
                    </p>
                    {dictation.supported ? (
                        <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            className={cn('size-7 shrink-0 rounded-full', dictation.listening && 'bg-destructive/10 text-destructive')}
                            aria-label={dictation.listening ? 'Stop dictating' : 'Dictate a message'}
                            aria-pressed={dictation.listening}
                            title={dictation.listening ? 'Stop dictating' : 'Dictate with the microphone'}
                            disabled={!ready}
                            onClick={dictation.toggle}
                        >
                            <MicIcon aria-hidden="true" />
                        </Button>
                    ) : null}
                    {counter.show ? <span className={cn('shrink-0 text-xs tabular-nums', counter.over ? 'font-medium text-destructive' : 'text-muted-foreground')} aria-label={`${counter.left} characters left`}>{counter.left.toLocaleString('en')}</span> : null}
                    {busy ? (
                        <Button type="button" size="icon" variant="outline" className="size-8 rounded-full" aria-label="Stop the assistant" title="Stop (Esc)" onClick={onStop} disabled={stopping}>
                            {stopping ? <Spinner /> : <SquareIcon className="fill-current" />}
                        </Button>
                    ) : null}
                    <Button type="submit" size="icon" className="size-8 rounded-full" aria-label="Send" aria-describedby={`${menuId}-help`} disabled={!canSend}>
                        {sending ? <Spinner /> : <ArrowUpIcon />}
                    </Button>
                </div>
            </form>
        </div>
    );
}

