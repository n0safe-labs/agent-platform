import { useEffect, useMemo, useState } from 'react';
import { DownloadIcon, EyeIcon, GitCompareIcon, PencilIcon, RotateCcwIcon, SaveIcon, SendIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';
import { CopyButton } from '@/components/session/copy-button';
import { HtmlFrame } from '@/components/session/html-frame';
import { artifactFilename, artifactMime, type Artifact } from '@/lib/artifacts';
import { clearArtifactOverride, diffStats, lineDiff, readArtifactOverride, writeArtifactOverride } from '@/lib/artifact-workspace';
import { cn } from '@/lib/utils';
import { downloadTextFile } from './download';
import { CodeBlock, Markdown } from './markdown';

type EditorView = 'preview' | 'edit' | 'diff';

const VIEWS: Array<{ key: EditorView; label: string; icon: typeof EyeIcon }> = [
    { key: 'preview', label: 'Preview', icon: EyeIcon },
    { key: 'edit', label: 'Edit', icon: PencilIcon },
    { key: 'diff', label: 'Changes', icon: GitCompareIcon },
];

/**
 * One artifact with a local editor. Edits live in localStorage under the artifact id; the conversation
 * keeps the original until the person inserts the edited text back into chat.
 */
export function ArtifactEditor({ artifact, onInsert }: { artifact: Artifact; onInsert?: (artifact: Artifact) => void }) {
    const [view, setView] = useState<EditorView>('preview');
    const [draft, setDraft] = useState(artifact.text);
    const [saved, setSaved] = useState(false);

    useEffect(() => {
        const stored = readArtifactOverride(artifact.id);
        setDraft(stored ?? artifact.text);
        setSaved(stored !== null);
        setView('preview');
    }, [artifact.id, artifact.text]);

    const dirty = draft !== artifact.text;
    const diff = useMemo(() => lineDiff(artifact.text, draft), [artifact.text, draft]);
    const stats = useMemo(() => diffStats(diff), [diff]);
    const editedArtifact: Artifact = { ...artifact, text: draft };

    const save = () => {
        if (!dirty) return;
        if (!writeArtifactOverride(artifact.id, draft)) {
            toast.error('Could not keep this edit locally. Storage may be full or blocked.');
            return;
        }
        setSaved(true);
        toast.success('Edit saved in this browser only');
    };
    const reset = () => {
        clearArtifactOverride(artifact.id);
        setDraft(artifact.text);
        setSaved(false);
        toast.success('Local edit removed');
    };
    const insert = () => {
        if (onInsert) {
            onInsert(editedArtifact);
            toast.success('Inserted into the composer');
            return;
        }
        navigator.clipboard?.writeText(draft).then(
            () => toast.success('No composer here. The edited artifact is copied — paste it into the message box.'),
            () => toast.error('Could not copy the edited artifact'),
        );
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-1.5 border-b px-2 py-2 sm:px-3">
                <div role="tablist" aria-label="Artifact view" className="flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5">
                    {VIEWS.map(({ key, label, icon: Icon }) => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            id={`artifact-tab-${key}`}
                            aria-selected={view === key}
                            aria-controls="artifact-panel"
                            tabIndex={view === key ? 0 : -1}
                            className={cn('inline-flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', view === key ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}
                            onClick={() => setView(key)}
                            onKeyDown={(event) => {
                                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                                event.preventDefault();
                                const index = VIEWS.findIndex((entry) => entry.key === view);
                                const next = VIEWS[(index + (event.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length]!;
                                setView(next.key);
                                document.getElementById(`artifact-tab-${next.key}`)?.focus();
                            }}
                        >
                            <Icon className="size-3.5" aria-hidden="true" />
                            {label}
                            {key === 'diff' && (stats.added || stats.removed) ? <span className="ml-0.5 font-mono text-[10px] text-muted-foreground">+{stats.added} −{stats.removed}</span> : null}
                        </button>
                    ))}
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-1">
                    {saved ? <Badge variant="outline" className="font-normal">Local edit</Badge> : null}
                    <Button type="button" size="sm" variant="outline" disabled={!dirty} onClick={save} title="Save this edit in the browser (Ctrl+S)">
                        <SaveIcon />Save
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={!saved && !dirty} onClick={reset} title="Drop the local edit and show the original">
                        <RotateCcwIcon />Reset
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => downloadTextFile(artifactFilename(editedArtifact), draft, artifactMime(editedArtifact))}>
                        <DownloadIcon />Download
                    </Button>
                    <CopyButton text={draft} label="Copy the artifact text" />
                    <Button type="button" size="sm" onClick={insert} aria-label={onInsert ? 'Insert the edited artifact into the composer' : 'Copy the edited artifact for the composer'}>
                        <SendIcon />{onInsert ? 'Insert' : 'Copy for chat'}
                    </Button>
                </div>
            </div>

            <p className="border-b bg-muted/30 px-3 py-1 text-[11px] text-muted-foreground">
                {saved ? 'Saved in this browser only. The conversation keeps the original until you insert the edit into chat.' : 'Edits are kept in this browser only until you insert the artifact into chat.'}
            </p>

            <div id="artifact-panel" role="tabpanel" aria-labelledby={`artifact-tab-${view}`} className="min-h-0 flex-1 overflow-auto p-3">
                {view === 'edit' ? (
                    <textarea
                        aria-label={`Edit ${artifact.title}`}
                        className="h-full min-h-64 w-full resize-none rounded-md border bg-transparent p-3 font-mono text-xs leading-relaxed focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                        value={draft}
                        spellCheck={false}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                                event.preventDefault();
                                save();
                            }
                        }}
                    />
                ) : view === 'diff' ? (
                    <div className="overflow-hidden rounded-lg border font-mono text-xs leading-relaxed">
                        <div className="flex items-center gap-2 border-b bg-muted/60 px-3 py-1.5 font-sans text-[11px] text-muted-foreground">
                            <span>Original and local edit</span>
                            <span className="text-success">+{stats.added}</span>
                            <span className="text-destructive">−{stats.removed}</span>
                        </div>
                        {stats.added || stats.removed ? (
                            <div role="table" aria-label="Line changes between the original artifact and the local edit">
                                {diff.map((line, index) => (
                                    <div key={index} role="row" className={cn('flex whitespace-pre px-2', line.type === 'add' && 'bg-success/10 text-success', line.type === 'remove' && 'bg-destructive/10 text-destructive')}>
                                        <span aria-hidden="true" className="w-4 shrink-0 select-none opacity-70">{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
                                        <span className="sr-only">{line.type === 'add' ? 'Added: ' : line.type === 'remove' ? 'Removed: ' : 'Unchanged: '}</span>
                                        <code role="cell" className="whitespace-pre-wrap break-words">{line.text || ' '}</code>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="px-3 py-6 text-center font-sans text-sm text-muted-foreground">No changes yet. Edit the artifact to compare it with the original.</p>
                        )}
                    </div>
                ) : artifact.kind === 'html' ? (
                    <HtmlFrame html={draft} title={artifact.title} className="h-full min-h-80" />
                ) : artifact.kind === 'markdown' ? (
                    <Markdown text={draft} />
                ) : (
                    <CodeBlock lang={artifact.lang} text={draft} />
                )}
            </div>
        </div>
    );
}
