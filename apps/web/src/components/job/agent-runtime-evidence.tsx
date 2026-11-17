import { useMemo } from 'react';
import { ScanSearchIcon, ShieldAlertIcon } from 'lucide-react';
import { DataSourceBadge } from '@/components/app/data-source';
import { EmptyState } from '@/components/app/kit';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

type Critique = { mode: string; diffChars: number; changed: number; verdict: string; summary: string; issues: Array<{ severity: string; title: string; detail?: string; file?: string }> };
type DryRun = { tool: string; kind: 'files' | 'command'; files: string[]; commands: string[]; risk: string; reasons: string[] };

const fence = (name: string) => new RegExp('```' + name + '\\s*\\n([\\s\\S]*?)```');

function latest<T>(session: Pick<Session, 'items'>, key: string, tag: string): T | null {
    const pattern = fence(tag);
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== key || typeof item.card.body !== 'string') continue;
        const match = pattern.exec(item.card.body);
        if (!match) continue;
        try {
            return JSON.parse(match[1]) as T;
        } catch {
            // Ignore a truncated card and keep looking.
        }
    }
    return null;
}

/** True when the run recorded a critic verdict or a dry-run preview: the Overview only mounts the evidence panel then. */
export const hasSelfCritique = (session: Pick<Session, 'items'>): boolean => Boolean(latest<Critique>(session, 'self-critique', 'agent-critique'));
export const hasDryRun = (session: Pick<Session, 'items'>): boolean => Boolean(latest<DryRun>(session, 'dry-run', 'agent-dry-run'));
export const hasRuntimeEvidence = (session: Pick<Session, 'items'>): boolean => hasSelfCritique(session) || hasDryRun(session);

/** The critic's verdict on the diff: what it checked, what it found and whether the agent got a fix turn. */
export function AgentSelfCritique({ session }: { session: Session }) {
    const critique = useMemo(() => latest<Critique>(session, 'self-critique', 'agent-critique'), [session]);
    if (!critique) return <EmptyState icon={<ScanSearchIcon />} title="No self-critique yet">When the run is configured for a critic pass, its verdict on the diff shows up here.</EmptyState>;
    return (
        <div className="grid gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-sm font-medium">Critic verdict: {critique.verdict}</h3>
                <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {critique.diffChars} diff chars over {critique.changed} file{critique.changed === 1 ? '' : 's'} · {critique.mode}
                    <DataSourceBadge source="measured" detail="Reported by the critic pass." />
                </span>
            </div>
            {critique.summary ? <p className="text-xs text-muted-foreground">{critique.summary}</p> : null}
            {critique.issues.length ? (
                <ul className="grid gap-1.5 text-sm" aria-label="Critic issues">
                    {critique.issues.map((issue, index) => (
                        <li key={index} className={cn('rounded-md border px-2 py-1.5', issue.severity === 'critical' || issue.severity === 'major' ? 'border-warning/40 bg-warning/5' : '')}>
                            <p className="font-medium">{issue.title}</p>
                            <p className="text-[11px] text-muted-foreground">{issue.severity}{issue.file ? ` · ${issue.file}` : ''}</p>
                            {issue.detail ? <p className="text-xs">{issue.detail}</p> : null}
                        </li>
                    ))}
                </ul>
            ) : <p className="text-xs text-success">No blocking issue.</p>}
        </div>
    );
}

/** The latest dry-run preview: the files or commands a mutating call would touch, and the risk it carries. */
export function AgentDryRun({ session }: { session: Session }) {
    const preview = useMemo(() => latest<DryRun>(session, 'dry-run', 'agent-dry-run'), [session]);
    if (!preview) return <EmptyState icon={<ShieldAlertIcon />} title="No dry-run preview yet">Write, patch and shell calls are described here when the run is in a preview or confirm mode.</EmptyState>;
    return (
        <div className="grid gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-sm font-medium">{preview.tool}</h3>
                <span className={cn('flex items-center gap-1 text-xs', preview.risk === 'high' ? 'text-destructive' : preview.risk === 'medium' ? 'text-warning' : 'text-muted-foreground')}>
                    risk: {preview.risk}
                    <DataSourceBadge source="estimated" detail="Risk is inferred from the call, not measured." />
                </span>
            </div>
            {preview.files.length ? <ul className="grid gap-0.5 text-xs" aria-label="Affected files">{preview.files.map((file) => <li key={file} className="break-all"><code title={file}>{file}</code></li>)}</ul> : null}
            {preview.commands.length ? <ul className="grid gap-0.5 text-xs" aria-label="Affected commands">{preview.commands.map((command) => <li key={command} className="break-all"><code title={command}>{command}</code></li>)}</ul> : null}
            {preview.reasons.length ? <p className="text-xs text-muted-foreground">{preview.reasons.join('; ')}.</p> : null}
        </div>
    );
}
