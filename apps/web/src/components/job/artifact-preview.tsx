import { useEffect, useState } from 'react';
import { DownloadIcon, EyeIcon, FileTextIcon, ImageIcon, TriangleAlertIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { EmptyState } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import {
    artifactPreviewMime,
    formatArtifactBytes,
    previewGuard,
    truncatePreview,
    type ArtifactPreviewKind,
} from '@/lib/job-artifacts';

interface Artifact {
    name: string;
    kind: string;
    bytes: number;
    truncated: boolean;
    createdAt: string;
}

type Preview = {
    artifact: Artifact;
    kind: ArtifactPreviewKind;
    text?: string;
    imageUrl?: string;
    cut?: boolean;
    error?: string;
};

function PreviewBody({ preview }: { preview: Preview }) {
    if (preview.error) return <p className="text-sm text-destructive">{preview.error}</p>;
    if (preview.imageUrl) return <img src={preview.imageUrl} alt={preview.artifact.name} className="max-h-[70vh] max-w-full object-contain" />;
    return (
        <pre className="max-h-[70vh] overflow-auto rounded-md border bg-muted/20 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">{preview.text ?? ''}</pre>
    );
}

/** Job artifacts with a bounded preview: text and logs read in place, images open as images; everything downloads. */
export function ArtifactPreviewPanel({ jobId }: { jobId: string }) {
    const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let alive = true;
        setError(null);
        fetch(`${apiBaseUrl}/agent-jobs/${jobId}/artifacts`, { credentials: 'include' })
            .then(async (response) => {
                if (!response.ok) throw new Error(`Artifacts failed (${response.status})`);
                return (await response.json()) as { artifacts: Artifact[] };
            })
            .then((data) => alive && setArtifacts(data.artifacts))
            .catch((cause: Error) => {
                if (alive) {
                    setArtifacts([]);
                    setError(cause.message);
                }
            });
        return () => { alive = false; };
    }, [jobId, attempt]);

    useEffect(() => () => { if (preview?.imageUrl) URL.revokeObjectURL(preview.imageUrl); }, [preview]);

    const open = async (artifact: Artifact) => {
        const guard = previewGuard(artifact);
        if (guard.blocked) {
            setPreview({ artifact, kind: guard.kind, error: guard.blocked === 'too-large' ? `Too large to preview (${formatArtifactBytes(artifact.bytes)}). Download it instead.` : 'This artifact has no preview.' });
            return;
        }
        setBusy(artifact.name);
        try {
            const response = await fetch(`${apiBaseUrl}/agent-jobs/${jobId}/artifacts/${encodeURIComponent(artifact.name)}`, { credentials: 'include' });
            if (!response.ok) throw new Error(`Preview failed (${response.status})`);
            if (guard.kind === 'image') {
                const bytes = await response.blob();
                const url = URL.createObjectURL(new Blob([bytes], { type: artifactPreviewMime(guard.kind, artifact.name) }));
                setPreview({ artifact, kind: guard.kind, imageUrl: url });
            } else {
                const text = await response.text();
                const cut = truncatePreview(text);
                setPreview({ artifact, kind: guard.kind, text: cut.text, cut: cut.truncated || artifact.truncated });
            }
        } catch (cause) {
            setPreview({ artifact, kind: guard.kind, error: cause instanceof Error ? cause.message : 'Could not load the artifact' });
        } finally {
            setBusy(null);
        }
    };

    if (!artifacts?.length) {
        return (
            <EmptyState
                icon={<FileTextIcon />}
                title={error ? 'Could not load the artifacts' : 'Not configured'}
                action={<Button size="xs" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Check again</Button>}
            >
                {error ?? 'No artifacts were attached to this job. Reports the agent or an operator attached show up here with a preview and a download.'}
            </EmptyState>
        );
    }

    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-medium [&_svg]:size-3.5"><FileTextIcon />Artifacts</h3>
            <ul className="grid gap-1 rounded-md border p-2">
                {artifacts.map((artifact) => {
                    const guard = previewGuard(artifact);
                    return (
                        <li key={artifact.name} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                            {guard.kind === 'image' ? <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={artifact.name}>{artifact.name}</span>
                            <Badge variant="outline" className="font-normal">{guard.kind}</Badge>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatArtifactBytes(artifact.bytes)}{artifact.truncated ? ' · cut' : ''}</span>
                            {guard.blocked === 'too-large' ? <TriangleAlertIcon className="size-3.5 text-warning" aria-label="Too large to preview" /> : null}
                            <Button size="xs" variant="outline" disabled={guard.blocked !== null || busy === artifact.name} onClick={() => void open(artifact)}>
                                <EyeIcon />{busy === artifact.name ? 'Loading…' : 'Preview'}
                            </Button>
                            <Button asChild size="xs" variant="outline">
                                <a href={`${apiBaseUrl}/agent-jobs/${jobId}/artifacts/${encodeURIComponent(artifact.name)}`} download={artifact.name}><DownloadIcon />Download</a>
                            </Button>
                        </li>
                    );
                })}
            </ul>

            <Dialog open={Boolean(preview)} onOpenChange={(next) => { if (!next) setPreview(null); }}>
                <DialogContent className="max-w-3xl">
                    <DialogHeader>
                        <DialogTitle className="truncate font-mono text-sm">{preview?.artifact.name}</DialogTitle>
                        <DialogDescription>
                            {preview ? `${preview.kind} · ${formatArtifactBytes(preview.artifact.bytes)}${preview.cut ? ' · preview truncated' : ''}` : ''}
                        </DialogDescription>
                    </DialogHeader>
                    {preview ? <PreviewBody preview={preview} /> : null}
                </DialogContent>
            </Dialog>
        </section>
    );
}
