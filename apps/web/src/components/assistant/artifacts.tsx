import { useState } from 'react';
import { CodeIcon, DownloadIcon, FileTextIcon, FolderSearchIcon, LayersIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { CopyButton } from '@/components/session/copy-button';
import { artifactFilename, artifactMime, type Artifact } from '@/lib/artifacts';
import { withLocalEdit } from '@/lib/artifact-workspace';
import { cn } from '@/lib/utils';
import { ArtifactEditor } from './artifact-editor';
import { ArtifactExplorerDialog } from './artifact-explorer';
import { downloadTextFile } from './download';

/**
 * One or several artifacts the assistant wrote, opened in a preview, editor and diff.
 * An `onInsert` callback sends the edited artifact back to the composer; without one the text is copied.
 */
export function ArtifactButton({ artifacts, label, compact = false, onInsert }: { artifacts: Artifact[]; label?: string; compact?: boolean; onInsert?: (artifact: Artifact) => void }) {
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const [explore, setExplore] = useState(false);
    if (!artifacts.length) return null;
    const current = artifacts[Math.min(active, artifacts.length - 1)]!;
    const effective = withLocalEdit(current).artifact;
    return (
        <>
            <Button
                type="button"
                size="sm"
                variant="outline"
                className={cn('gap-1.5', compact && 'h-7 px-2 text-xs')}
                onClick={() => { setActive(0); setOpen(true); }}
                title="Open the files the assistant wrote"
            >
                <LayersIcon className="size-3.5" aria-hidden="true" />
                {label ?? `${artifacts.length} artifact${artifacts.length === 1 ? '' : 's'}`}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="flex h-[min(82dvh,48rem)] w-[min(64rem,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0">
                    <DialogHeader className="border-b p-4 pr-12">
                        <div className="flex flex-wrap items-start gap-2">
                            <div className="min-w-0 flex-1">
                                <DialogTitle className="truncate text-base">{current.title}</DialogTitle>
                                <DialogDescription className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                                    <Badge variant="secondary" className="font-normal">{current.lang || 'text'}</Badge>
                                    <span>{current.kind === 'html' ? 'HTML preview' : current.kind === 'markdown' ? 'Document' : 'Source code'}</span>
                                    <span>{current.text.length.toLocaleString('en')} characters</span>
                                </DialogDescription>
                            </div>
                            <div className="flex items-center gap-1">
                                <CopyButton text={effective.text} label="Copy the artifact" />
                                <Button type="button" size="sm" variant="outline" onClick={() => downloadTextFile(artifactFilename(effective), effective.text, artifactMime(effective))}>
                                    <DownloadIcon />Download
                                </Button>
                                {artifacts.length > 1 ? (
                                    <Button type="button" size="sm" variant="outline" onClick={() => setExplore(true)} aria-label="Browse and download all artifacts" title="Browse all artifacts">
                                        <FolderSearchIcon /><span className="hidden sm:inline">All files</span>
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    </DialogHeader>
                    {artifacts.length > 1 ? (
                        <div className="flex gap-1 overflow-x-auto border-b px-3 py-2 scrollbar-none" role="tablist" aria-label="Artifacts">
                            {artifacts.map((artifact, index) => (
                                <button
                                    key={artifact.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={index === active}
                                    aria-controls="artifact-panel"
                                    tabIndex={index === active ? 0 : -1}
                                    className={cn('flex max-w-64 shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', index === active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60')}
                                    onClick={() => setActive(index)}
                                    onKeyDown={(event) => {
                                        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                                        event.preventDefault();
                                        const next = (index + (event.key === 'ArrowRight' ? 1 : artifacts.length - 1)) % artifacts.length;
                                        setActive(next);
                                        const node = event.currentTarget.parentElement?.children[next];
                                        if (node instanceof HTMLElement) node.focus();
                                    }}
                                >
                                    {artifact.kind === 'html' ? <CodeIcon className="size-3.5 shrink-0" aria-hidden="true" /> : artifact.kind === 'markdown' ? <FileTextIcon className="size-3.5 shrink-0" aria-hidden="true" /> : <CodeIcon className="size-3.5 shrink-0" aria-hidden="true" />}
                                    <span className="truncate">{artifact.title}</span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                    <ArtifactEditor key={current.id} artifact={current} {...(onInsert ? { onInsert } : {})} />
                </DialogContent>
            </Dialog>
            <ArtifactExplorerDialog
                open={explore}
                onOpenChange={setExplore}
                artifacts={artifacts}
                title="Conversation artifacts"
                onOpenArtifact={(artifact) => {
                    const index = artifacts.findIndex((entry) => entry.id === artifact.id);
                    if (index >= 0) setActive(index);
                    setExplore(false);
                }}
            />
        </>
    );
}
