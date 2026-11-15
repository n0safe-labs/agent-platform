import { useEffect, useMemo, useState } from 'react';
import { DownloadIcon, FileTextIcon, FolderSearchIcon, SearchIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import type { Artifact } from '@/lib/artifacts';
import { applyLocalEdits, artifactBundle, filterArtifacts, groupArtifacts } from '@/lib/artifact-workspace';
import { langLabel } from '@/lib/markdown';
import { downloadTextFile } from './download';

const bundleFilename = (title: string): string => {
    const base = title.replace(/[^\w.\- ]+/g, '-').replace(/\s+/g, '-').replace(/^[.\- ]+|[.\- ]+$/g, '').trim().replace(/-artifacts$/i, '') || 'conversation';
    return `${base}-artifacts.md`;
};

/** Every artifact of a conversation, grouped by kind and language, searchable, downloadable as one markdown file. */
export function ArtifactExplorerDialog({
    open,
    onOpenChange,
    artifacts,
    title = 'Artifacts',
    onOpenArtifact,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    artifacts: readonly Artifact[];
    title?: string;
    onOpenArtifact?: (artifact: Artifact) => void;
}) {
    const [query, setQuery] = useState('');
    useEffect(() => {
        if (!open) setQuery('');
    }, [open]);

    // Saved local edits are what the person sees, so the explorer lists and bundles those.
    const all = useMemo(() => applyLocalEdits(artifacts), [artifacts]);
    const shown = useMemo(() => filterArtifacts(all, query), [all, query]);
    const groups = useMemo(() => groupArtifacts(shown), [shown]);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex h-[min(80dvh,44rem)] w-[min(48rem,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0">
                <DialogHeader className="border-b p-4 pr-12">
                    <div className="flex flex-wrap items-start gap-2">
                        <div className="min-w-0 flex-1">
                            <DialogTitle className="flex items-center gap-2 text-base"><FolderSearchIcon className="size-4" aria-hidden="true" />{title}</DialogTitle>
                            <DialogDescription className="mt-1 text-xs">
                                {all.length} artifact{all.length === 1 ? '' : 's'} from this conversation, grouped by kind and language. Local edits are included.
                            </DialogDescription>
                        </div>
                        <Button type="button" size="sm" variant="outline" disabled={!shown.length} onClick={() => downloadTextFile(bundleFilename(title), artifactBundle(shown, title), 'text/markdown;charset=utf-8')}>
                            <DownloadIcon />Download all
                        </Button>
                    </div>
                </DialogHeader>

                <div className="border-b p-3">
                    <div className="relative">
                        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search titles, languages and text…" aria-label="Search artifacts" className="pl-8" />
                    </div>
                </div>

                <div className="min-h-0 flex-1 overflow-auto p-2">
                    {shown.length ? (
                        groups.map((group) => (
                            <section key={group.key} className="mb-3" aria-labelledby={`artifact-group-${group.key.replace(/[^\w-]+/g, '-')}`}>
                                <h3 id={`artifact-group-${group.key.replace(/[^\w-]+/g, '-')}`} className="px-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                                    {group.label} <span className="font-normal normal-case">({group.artifacts.length})</span>
                                </h3>
                                <ul className="grid gap-1">
                                    {group.artifacts.map((artifact) => {
                                        const content = (
                                            <>
                                                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                                <span className="min-w-0 flex-1 truncate text-sm">{artifact.title}</span>
                                                <Badge variant="secondary" className="shrink-0 font-normal">{langLabel(artifact.lang)}</Badge>
                                                <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">{artifact.text.length.toLocaleString('en')} chars</span>
                                            </>
                                        );
                                        return (
                                            <li key={artifact.id}>
                                                {onOpenArtifact ? (
                                                    <button
                                                        type="button"
                                                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                                                        onClick={() => onOpenArtifact(artifact)}
                                                    >
                                                        {content}
                                                    </button>
                                                ) : (
                                                    <div className="flex w-full items-center gap-2 px-2 py-1.5">{content}</div>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        ))
                    ) : (
                        <p className="px-3 py-10 text-center text-sm text-muted-foreground">{all.length ? 'No artifact matches this search.' : 'This conversation has no artifacts yet.'}</p>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
