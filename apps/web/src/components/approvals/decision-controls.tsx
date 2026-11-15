/** Approve/deny controls for one queue item, with the options its API supports. */
import { useState } from 'react';
import { ShieldCheckIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ConfirmDialog, LoadingButton, SelectField, SwitchField, TextField } from '@/components/app/kit';
import { DURATION_LABEL, allowedDurations } from '@/lib/capabilities';
import type { CapabilityDuration } from '@/lib/capabilities';
import type { QueueItem } from './queue';
import type { Decision } from './use-queue-actions';

export interface EnvironmentOption {
    id: string;
    name: string;
    scope: string;
    status: string;
}

const DENY_TEXT: Record<'repository' | 'capability' | 'environment', { title: string; description: string; label: string }> = {
    repository: { title: 'Deny this repository?', description: 'The agent will not be able to use this repository in this job.', label: 'Deny' },
    capability: { title: 'Deny this request?', description: 'The agent is told it was refused and carries on without it.', label: 'Deny' },
    environment: { title: 'Decline this environment request?', description: 'The agent is told it has to do without an environment.', label: 'Decline' },
};

export function DecisionControls({ item, canDecide, busy, anyBusy, environments, onDecide }: {
    item: QueueItem;
    canDecide: boolean;
    busy: boolean;
    anyBusy: boolean;
    environments: EnvironmentOption[];
    onDecide: (decision: Decision) => void;
}) {
    const [duration, setDuration] = useState<CapabilityDuration>('job');
    const [note, setNote] = useState('');
    const [remember, setRemember] = useState(false);
    const [role, setRole] = useState<'viewer' | 'admin'>('viewer');
    const [environmentId, setEnvironmentId] = useState('');

    if (!canDecide || !item.pending) return null;

    const source = item.source;
    const disabled = anyBusy;
    const approve = () => {
        switch (source.kind) {
            case 'repository':
                return onDecide({ approve: true, remember });
            case 'capability':
                return onDecide({ approve: true, duration: allowedDurations(source.request.kind).includes(duration) ? duration : 'job', note: note.trim() });
            case 'person':
                return onDecide({ approve: true, role });
            case 'environment':
                return onDecide({ approve: true, ...(environmentId ? { environmentId } : {}) });
        }
    };

    const deny = () => onDecide({ approve: false, ...(source.kind === 'capability' ? { note: note.trim() } : {}) });

    const scoped = source.kind === 'environment' ? environments.filter((environment) => environment.status !== 'retired' && (environment.scope === source.request.scope || environment.scope === 'global')) : [];
    const durations = source.kind === 'capability' ? allowedDurations(source.request.kind) : [];

    return (
        <div className="grid gap-3 rounded-md border bg-muted/30 p-3" onClick={(event) => event.stopPropagation()}>
            {source.kind === 'capability' ? (
                <div className="flex flex-wrap items-end gap-2">
                    {durations.length > 1 ? (
                        <SelectField<CapabilityDuration>
                            small
                            className="w-44"
                            label="How long"
                            value={duration}
                            options={durations.map((value) => ({ value, label: DURATION_LABEL[value] }))}
                            onChange={(value) => setDuration(value || 'job')}
                        />
                    ) : null}
                    <TextField className="min-w-48 flex-1" label="Note (optional)" value={note} maxLength={500} placeholder="Shown to the agent and kept in history" onChange={setNote} />
                </div>
            ) : null}
            {source.kind === 'repository' ? (
                <SwitchField checked={remember} onChange={setRemember} label="Also grant for the whole project" hint="Otherwise only this job gets the repository." />
            ) : null}
            {source.kind === 'person' ? (
                <SelectField<'viewer' | 'admin'>
                    small
                    className="w-56"
                    label="Role"
                    value={role}
                    options={[
                        { value: 'viewer', label: 'Viewer (read-only)' },
                        { value: 'admin', label: 'Administrator' },
                    ]}
                    onChange={(value) => setRole(value || 'viewer')}
                />
            ) : null}
            {source.kind === 'environment' ? (
                <SelectField
                    small
                    className="w-64"
                    label="Which environment answers it"
                    value={environmentId}
                    clearLabel="No environment in particular"
                    options={scoped.map((environment) => ({ value: environment.id, label: environment.name }))}
                    onChange={(value) => setEnvironmentId(value)}
                />
            ) : null}
            {source.kind === 'capability' && source.request.kind === 'secret' ? (
                <p className="text-xs text-warning">The agent will be able to read its value; only approve if you trust this job.</p>
            ) : null}
            {item.blocked ? <p className="text-xs text-destructive">{item.blocked}</p> : null}
            <div className="flex flex-wrap gap-2">
                <LoadingButton loading={busy} disabled={disabled || Boolean(item.blocked)} onClick={approve}>
                    <ShieldCheckIcon /> {source.kind === 'environment' ? 'Resolve' : 'Approve'}
                </LoadingButton>
                {source.kind === 'person' ? (
                    <Button variant="outline" disabled={disabled} className="text-destructive hover:text-destructive" onClick={deny}>
                        <XIcon /> Dismiss
                    </Button>
                ) : (
                    <ConfirmDialog
                        destructive
                        title={DENY_TEXT[source.kind].title}
                        description={DENY_TEXT[source.kind].description}
                        confirmLabel={DENY_TEXT[source.kind].label}
                        onConfirm={deny}
                    >
                        <Button variant="outline" disabled={disabled} className="text-destructive hover:text-destructive">
                            <XIcon /> {DENY_TEXT[source.kind].label}
                        </Button>
                    </ConfirmDialog>
                )}
            </div>
        </div>
    );
}
