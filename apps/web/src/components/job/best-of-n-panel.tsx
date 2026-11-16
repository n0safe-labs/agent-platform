import { useEffect, useState } from 'react';
import { CheckCircle2Icon, TrophyIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { useAuth } from '@/lib/auth';
import { apiBaseUrl } from '@/lib/api';

interface Candidate {
    jobId: string;
    state: string;
    title: string | null;
    label: string;
    index: number;
    total: number;
    seed: string;
    startedAt: string | null;
    finishedAt: string | null;
    resultSummary: string | null;
    winner: boolean;
}

async function call(path: string, init?: RequestInit) {
    const response = await fetch(`${apiBaseUrl}${path}`, { credentials: 'include', ...init });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Request failed (${response.status})`);
    }
    return (await response.json()) as Record<string, unknown>;
}

/** N independent attempts at the same task; a person picks the winner and the choice is recorded on the parent job. */
export function BestOfNPanel({ jobId }: { jobId: string }) {
    const { canWrite } = useAuth();
    const [candidates, setCandidates] = useState<Candidate[]>([]);
    const [winner, setWinner] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = () => {
        let alive = true;
        fetch(`${apiBaseUrl}/agent-jobs/${jobId}/best-of-n`, { credentials: 'include' })
            .then(async (response) => {
                if (!response.ok) throw new Error(`Candidates failed (${response.status})`);
                return (await response.json()) as { candidates: Candidate[]; winner: string | null };
            })
            .then((data) => {
                if (!alive) return;
                setCandidates(data.candidates);
                setWinner(data.winner);
            })
            .catch((cause: Error) => alive && setError(cause.message))
            .finally(() => alive && setLoading(false));
        return () => {
            alive = false;
        };
    };

    useEffect(load, [jobId]);

    if (!loading && !candidates.length && !canWrite) return null;

    const create = async () => {
        setBusy(true);
        setError(null);
        try {
            await call(`/agent-jobs/${jobId}/best-of-n?count=3`, { method: 'POST' });
            load();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not start candidates');
        } finally {
            setBusy(false);
        }
    };

    const pick = async (candidateId: string) => {
        setBusy(true);
        setError(null);
        try {
            await call(`/agent-jobs/${jobId}/best-of-n/${candidateId}/pick`, { method: 'POST' });
            setWinner(candidateId);
            setCandidates((current) => current.map((candidate) => ({ ...candidate, winner: candidate.jobId === candidateId })));
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not record the pick');
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground [&_svg]:size-3.5">
                <TrophyIcon />Best of N
                {winner ? <Badge variant="outline" className="font-normal">winner picked</Badge> : null}
                {canWrite ? (
                    <Button size="xs" variant="outline" className="ml-auto font-normal normal-case tracking-normal" disabled={busy} onClick={() => void create()}>
                        Run 3 candidates
                    </Button>
                ) : null}
            </h3>
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
            {candidates.length ? (
                <ul className="grid gap-1 rounded-md border p-2">
                    {candidates.map((candidate) => (
                        <li key={candidate.jobId} className={`flex min-w-0 items-center gap-2 rounded px-1 py-1 text-sm ${candidate.winner ? 'bg-success/10' : ''}`}>
                            {candidate.winner ? <CheckCircle2Icon className="size-3.5 shrink-0 text-success" aria-label="Winner" /> : <span className="size-3.5 shrink-0 rounded-full border" aria-hidden="true" />}
                            <span className="shrink-0 font-medium">{candidate.label}</span>
                            <Badge variant="outline" className="font-normal">{candidate.state.toLowerCase()}</Badge>
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={candidate.resultSummary ?? candidate.title ?? candidate.seed}>
                                {candidate.resultSummary || candidate.title || `seed ${candidate.seed}`}
                            </span>
                            {canWrite && !candidate.winner ? (
                                <Button size="xs" variant="outline" disabled={busy} onClick={() => void pick(candidate.jobId)}>Pick</Button>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-xs text-muted-foreground">No candidates yet.</p>
            )}
        </section>
    );
}
