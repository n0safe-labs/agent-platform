import { useEffect, useState } from 'react';
import { DownloadIcon, FileTextIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { apiBaseUrl } from '@/lib/api';

interface Artifact {
    name: string;
    kind: string;
    bytes: number;
    truncated: boolean;
    createdAt: string;
}

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} kB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);

/** Bounded reports the agent or an operator attached to the job, with a direct download. */
export function ArtifactPanel({ jobId }: { jobId: string }) {
    const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
    const [error, setError] = useState<string | null>(null);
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
        return () => {
            alive = false;
        };
    }, [jobId, attempt]);

    if (error) {
        return (
            <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1">{error}</span>
                <Button size="xs" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
            </div>
        );
    }
    if (!artifacts?.length) return null;

    return (
        <section className="grid min-w-0 gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground [&_svg]:size-3.5">
                <FileTextIcon />Artifacts
            </h3>
            <ul className="grid gap-1 rounded-md border p-2">
                {artifacts.map((artifact) => (
                    <li key={artifact.name} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={artifact.name}>{artifact.name}</span>
                        <Badge variant="outline" className="shrink-0 font-normal">{artifact.kind.replace('_', ' ')}</Badge>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{size(artifact.bytes)}{artifact.truncated ? ' · cut' : ''}</span>
                        <Button asChild size="xs" variant="outline">
                            <a href={`${apiBaseUrl}/agent-jobs/${jobId}/artifacts/${encodeURIComponent(artifact.name)}`} download={artifact.name}>
                                <DownloadIcon />Download
                            </a>
                        </Button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
