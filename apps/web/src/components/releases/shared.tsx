import { useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';
import { downloadTextFile } from '@/components/assistant/download';
import type { GateStatus, RiskLevel } from '@/lib/releases';
import { cn } from '@/lib/utils';

/** One titled block in the release centre. */
export function ReleaseSection({ id, title, description, action, children }: { id: string; title: string; description: ReactNode; action?: ReactNode; children: ReactNode }) {
    return (
        <section aria-labelledby={id} className="grid gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                    <h2 id={id} className="text-lg font-semibold tracking-tight">{title}</h2>
                    <p className="text-sm text-muted-foreground">{description}</p>
                </div>
                {action}
            </div>
            {children}
        </section>
    );
}

const GATE_TONE: Record<GateStatus, { tone: 'ok' | 'err' | 'warn' | 'info' | 'plain'; label: string }> = {
    passed: { tone: 'ok', label: 'Passed' },
    failed: { tone: 'err', label: 'Failed' },
    running: { tone: 'info', label: 'Running' },
    pending: { tone: 'plain', label: 'No evidence' },
};

const TONE_CLASS = {
    ok: 'border-transparent bg-success/15 text-success',
    err: 'border-transparent bg-destructive/15 text-destructive',
    warn: 'border-transparent bg-warning/15 text-warning',
    info: 'border-transparent bg-info/15 text-info',
    plain: 'border-transparent bg-muted text-muted-foreground',
};

export function GateBadge({ status }: { status: GateStatus }) {
    const meta = GATE_TONE[status];
    return (
        <Badge variant="outline" className={cn('gap-1.5 font-medium', TONE_CLASS[meta.tone])}>
            <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
            {meta.label}
        </Badge>
    );
}

const RISK_TONE: Record<RiskLevel, string> = {
    low: TONE_CLASS.ok,
    medium: TONE_CLASS.warn,
    high: TONE_CLASS.err,
};

export function RiskBadge({ level }: { level: RiskLevel }) {
    return <Badge variant="outline" className={cn('font-medium capitalize', RISK_TONE[level])}>{level} risk</Badge>;
}

export function SeverityBadge({ severity }: { severity: 'low' | 'medium' | 'high' }) {
    return <Badge variant="outline" className={cn('font-medium capitalize', RISK_TONE[severity])}>{severity}</Badge>;
}

/** A button that confirms it copied, then goes back to normal. */
export function CopyTextButton({ text, label = 'Copy', size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'default' }) {
    const [done, setDone] = useState(false);
    return (
        <Button
            type="button"
            variant="outline"
            size={size}
            onClick={() => {
                navigator.clipboard?.writeText(text).then(
                    () => {
                        setDone(true);
                        window.setTimeout(() => setDone(false), 1500);
                    },
                    () => toast.error('Could not copy'),
                );
            }}
        >
            {done ? <CheckIcon /> : <CopyIcon />}
            {done ? 'Copied' : label}
        </Button>
    );
}

export function DownloadTextButton({ filename, text, label = 'Download' }: { filename: string; text: string; label?: string }) {
    return (
        <Button type="button" variant="outline" size="sm" onClick={() => downloadTextFile(filename, text)}>
            <DownloadIcon />
            {label}
        </Button>
    );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
    return (
        <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
            {children}
            <ExternalLinkIcon className="size-3" aria-hidden="true" />
        </a>
    );
}

/** A filename-safe fragment for downloads. */
export const filePart = (value: string): string => value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'release';
