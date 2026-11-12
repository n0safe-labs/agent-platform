import type { ReactNode } from 'react';
import { FileIcon, FolderIcon } from 'lucide-react';
import { CopyButton } from './copy-button';
import { cn } from '@/lib/utils';
import type { ToolPart } from '@/lib/session';
import type { ToolView } from '@/lib/tool-view';
import { parseDiff, parseListing, parseRead, parseSearch, parseStatus, shellBody, type DiffLine } from '@/lib/tool-output';

/**
 * Rich views of what a tool printed: a search grouped by file, a coloured diff, a terminal, a file with line numbers.
 * Every box is capped (rows shown, height, width) and scrolls inside itself; none can widen the transcript. A view
 * is only used when the text really has that shape: otherwise the caller shows the plain output.
 */
const BOX = 'max-h-80 max-w-full overflow-auto rounded-md border bg-card font-mono text-xs leading-relaxed';

function Frame({ title, raw, children, right }: { title: string; raw: string; children: ReactNode; right?: ReactNode }) {
    return (
        <div className="min-w-0 max-w-full">
            <div className="flex items-center justify-between gap-2 pb-1">
                <span className="min-w-0 truncate text-xs font-medium">{title}</span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    {right}
                    <CopyButton text={raw} label={`Copy ${title.toLowerCase()}`} />
                </span>
            </div>
            {children}
        </div>
    );
}

const More = ({ count, what }: { count: number; what: string }) => (count > 0 ? <div className="px-2 py-1 text-muted-foreground">… {count.toLocaleString()} more {what} (copy to get all)</div> : null);

const SEARCH_FILES = 15;
const SEARCH_ROWS = 8;

function SearchView({ output }: { output: string }) {
    const groups = parseSearch(output);
    if (!groups) return null;
    const total = groups.reduce((sum, group) => sum + group.matches.length, 0);
    return (
        <Frame title={`${total} match${total === 1 ? '' : 'es'} in ${groups.length} file${groups.length === 1 ? '' : 's'}`} raw={output}>
            <div className={BOX} tabIndex={0}>
                {groups.slice(0, SEARCH_FILES).map((group) => (
                    <div key={group.path} className="border-b last:border-0">
                        <div className="sticky top-0 truncate bg-muted px-2 py-1 font-medium" title={group.path}>{group.path}<span className="ml-2 font-normal text-muted-foreground">{group.matches.length}</span></div>
                        {group.matches.slice(0, SEARCH_ROWS).map((match, index) => (
                            <div key={index} className="flex gap-2 px-2 hover:bg-muted/40">
                                <span className="w-9 shrink-0 select-none text-right text-muted-foreground tabular-nums">{match.line}</span>
                                <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{match.text}</span>
                            </div>
                        ))}
                        <More count={group.matches.length - SEARCH_ROWS} what="matches in this file" />
                    </div>
                ))}
                <More count={groups.length - SEARCH_FILES} what="files" />
            </div>
        </Frame>
    );
}

const DIFF_ROWS = 400;
const DIFF_STYLE: Record<DiffLine['kind'], string> = {
    file: 'bg-muted font-medium',
    hunk: 'bg-info/10 text-info',
    add: 'bg-success/10 text-success',
    del: 'bg-destructive/10 text-destructive',
    ctx: '',
    meta: 'text-muted-foreground',
};

function DiffOutputView({ output }: { output: string }) {
    const diff = parseDiff(output);
    if (!diff) return null;
    return (
        <Frame
            title={`${diff.files} file${diff.files === 1 ? '' : 's'} changed`}
            raw={output}
            right={<span className="tabular-nums"><span className="text-success">+{diff.additions}</span> <span className="text-destructive">−{diff.deletions}</span></span>}
        >
            <div className={BOX} tabIndex={0}>
                {diff.lines.slice(0, DIFF_ROWS).map((line, index) => (
                    <div key={index} className={cn('flex whitespace-pre px-2', DIFF_STYLE[line.kind])}>
                        <span className="w-4 shrink-0 select-none opacity-70" aria-hidden="true">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
                        <span>{line.text || ' '}</span>
                    </div>
                ))}
                <More count={diff.lines.length - DIFF_ROWS} what="lines" />
            </div>
        </Frame>
    );
}

const READ_ROWS = 300;

function CodeView({ output, start, title }: { output: string; start: number; title: string }) {
    const rows = parseRead(output, start);
    if (!rows) return null;
    return (
        <Frame title={title} raw={output}>
            <div className={BOX} tabIndex={0}>
                {rows.slice(0, READ_ROWS).map((row) => (
                    <div key={row.n} className="flex whitespace-pre-wrap px-2 hover:bg-muted/40">
                        <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground tabular-nums">{row.n}</span>
                        <span className="min-w-0 [overflow-wrap:anywhere]">{row.text || ' '}</span>
                    </div>
                ))}
                <More count={rows.length - READ_ROWS} what="lines" />
            </div>
        </Frame>
    );
}

function TerminalView({ view, output }: { view: ToolView; output: string }) {
    const { body, stderr } = shellBody(output);
    const status = view.timedOut ? 'timed out' : view.exitCode === undefined || view.exitCode === null ? null : `exit ${view.exitCode}`;
    const failed = view.timedOut || (view.exitCode !== undefined && view.exitCode !== null && view.exitCode !== 0);
    return (
        <Frame title="Terminal" raw={`${view.command ? `$ ${view.command}\n` : ''}${body}${stderr ? `\n${stderr}` : ''}`} right={status ? <span className={cn('font-medium', failed ? 'text-destructive' : 'text-success')}>{status}</span> : null}>
            <div className="terminal max-w-full" tabIndex={0}>
                {view.command ? <div className="text-zinc-400"><span className="select-none text-emerald-400">$ </span><span className="text-zinc-100">{view.command}</span></div> : null}
                {body ? <div>{body}</div> : !stderr ? <div className="text-zinc-500">(no output)</div> : null}
                {stderr ? <div className="mt-1 text-red-300">{stderr}</div> : null}
            </div>
        </Frame>
    );
}

const STATUS_STYLE: Record<string, string> = {
    modified: 'bg-warning/10 text-warning',
    added: 'bg-success/10 text-success',
    untracked: 'bg-success/10 text-success',
    deleted: 'bg-destructive/10 text-destructive',
    renamed: 'bg-info/10 text-info',
    changed: 'bg-muted text-muted-foreground',
};

function StatusView({ output }: { output: string }) {
    const entries = parseStatus(output);
    if (!entries) return null;
    return (
        <Frame title={`${entries.length} changed file${entries.length === 1 ? '' : 's'}`} raw={output}>
            <ul className={cn(BOX, 'divide-y')} tabIndex={0}>
                {entries.slice(0, 200).map((entry) => (
                    <li key={entry.path} className="flex items-center gap-2 px-2 py-1">
                        <span className={cn('w-20 shrink-0 rounded px-1.5 py-0.5 text-center text-[11px] font-medium', STATUS_STYLE[entry.label])}>{entry.label}</span>
                        <span className="min-w-0 truncate" title={entry.path}>{entry.path}</span>
                    </li>
                ))}
                <More count={entries.length - 200} what="files" />
            </ul>
        </Frame>
    );
}

const LIST_ROWS = 200;

function FilesView({ output, title }: { output: string; title?: string }) {
    const listing = parseListing(output);
    const dirs = listing?.dirs ?? [];
    const files = listing ? listing.files : output.split(/\r?\n/).filter((row) => row.trim());
    if (!listing && (!files.length || /^No files match/.test(output.trim()))) return null;
    const rows = [...dirs.map((name) => ({ name, dir: true })), ...files.map((name) => ({ name, dir: false }))];
    return (
        <Frame title={title ?? (listing ? `${listing.path || '.'}: ${rows.length}${listing.more ? '+' : ''} entries` : `${rows.length} file${rows.length === 1 ? '' : 's'}`)} raw={output}>
            <ul className={cn(BOX, 'columns-1 p-1 sm:columns-2')} tabIndex={0}>
                {rows.slice(0, LIST_ROWS).map((row) => (
                    <li key={row.name} className="flex items-center gap-1.5 px-1 py-0.5">
                        {row.dir ? <FolderIcon className="size-3.5 shrink-0 text-info" aria-hidden="true" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <span className="min-w-0 truncate" title={row.name}>{row.name}</span>
                    </li>
                ))}
                {rows.length > LIST_ROWS ? <li className="px-1 text-muted-foreground">… {rows.length - LIST_ROWS} more</li> : null}
            </ul>
        </Frame>
    );
}

/**
 * The rich view of a finished call's output, or null when the plain text is the better view (an error, a shape that
 * was not recognised, nothing printed yet).
 */
export function richOutput(tool: Pick<ToolPart, 'output' | 'isError' | 'name' | 'input'>, view: ToolView): ReactNode | null {
    const output = tool.output ?? '';
    if (!output.trim() || tool.isError) return null;
    switch (view.kind) {
        case 'search': {
            const node = <SearchView output={output} />;
            return parseSearch(output) ? node : null;
        }
        case 'git': {
            if (parseDiff(output)) return <DiffOutputView output={output} />;
            return parseStatus(output) ? <StatusView output={output} /> : null;
        }
        case 'read': {
            if (!parseRead(output)) return null;
            let start = 1;
            try {
                const input = JSON.parse(tool.input ?? '{}') as Record<string, unknown>;
                start = Math.max(1, Number(input.start_line ?? input.offset) || 1);
            } catch {
                // Plain numbering from 1.
            }
            return <CodeView output={output} start={start} title={view.target || 'File'} />;
        }
        case 'shell':
            return <TerminalView view={view} output={output} />;
        case 'list':
            return parseListing(output) ? <FilesView output={output} /> : null;
        case 'find':
            return /^No files match/.test(output.trim()) ? null : <FilesView output={output} />;
        default:
            return null;
    }
}
