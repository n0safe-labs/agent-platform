/** Small shared pieces of the approval queue: type, risk and status labels. */
import type { ReactNode } from 'react';
import { GitBranchIcon, GlobeIcon, UserIcon, ZapIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { StatusBadge } from '@/components/app/kit';
import type { Tone } from '@/components/app/kit';
import { QUEUE_TYPE_LABEL, type QueueStatus, type QueueType, type RiskAssessment } from './queue';

const TYPE_ICON: Record<QueueType, ReactNode> = {
    repository: <GitBranchIcon />,
    capability: <ZapIcon />,
    person: <UserIcon />,
    environment: <GlobeIcon />,
};

export function TypeIcon({ type }: { type: QueueType }) {
    return (
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4" aria-hidden="true">
            {TYPE_ICON[type]}
        </span>
    );
}

export function TypeBadge({ type }: { type: QueueType }) {
    return <Badge variant="outline">{QUEUE_TYPE_LABEL[type]}</Badge>;
}

const RISK_TONE: Record<RiskAssessment['level'], Tone> = { low: 'plain', medium: 'warn', high: 'err', critical: 'err' };
const RISK_LABEL: Record<RiskAssessment['level'], string> = { low: 'Low risk', medium: 'Medium risk', high: 'High risk', critical: 'Critical risk' };

export function RiskBadge({ risk }: { risk: RiskAssessment }) {
    return (
        <span title={risk.reasons.join(' · ') || 'No risk signals'}>
            <StatusBadge tone={RISK_TONE[risk.level]}>{RISK_LABEL[risk.level]}</StatusBadge>
        </span>
    );
}

const STATUS: Record<QueueStatus, { tone: Tone; label: string }> = {
    pending: { tone: 'warn', label: 'Pending' },
    approved: { tone: 'ok', label: 'Approved' },
    denied: { tone: 'err', label: 'Denied' },
    resolved: { tone: 'ok', label: 'Resolved' },
    declined: { tone: 'plain', label: 'Declined' },
};

export function DecisionBadge({ status }: { status: QueueStatus }) {
    const meta = STATUS[status];
    return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
}
