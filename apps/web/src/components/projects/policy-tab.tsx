import { useState } from 'react';
import { CircleCheckIcon, CircleXIcon } from 'lucide-react';
import { Field, Notice, SelectField, TextField } from '@/components/app/kit';
import { Section } from '@/components/projects/section';
import {
    ROLE_LABELS,
    simulatePolicy,
    type ActorKind,
    type SimTrigger,
} from '@/components/projects/capabilities-model';
import type { TabProps } from '@/components/projects/types';

const ACTORS: Array<{ value: ActorKind; label: string }> = [
    { value: 'trusted', label: 'Owner, member or collaborator' },
    { value: 'listed', label: 'Person on the project list' },
    { value: 'stranger', label: 'Stranger (no write access)' },
];

const TRIGGERS: Array<{ value: SimTrigger; label: string }> = [
    { value: 'mention', label: 'Tagged the bot' },
    { value: 'label', label: 'Applied the trigger label' },
    { value: 'assignment', label: 'Assigned the bot' },
    { value: 'command', label: 'Wrote the comment command' },
    { value: 'opened', label: 'Opened a new issue' },
    { value: 'reply', label: 'Replied on the bot’s thread' },
    { value: 'automatic', label: 'Automatic review' },
    { value: 'manual', label: 'Manual run from the dashboard' },
];

/** Walk one proposed job through the draft policy. No request leaves the browser. */
export function PolicyTab({ draft }: TabProps) {
    const [actorKind, setActorKind] = useState<ActorKind>('trusted');
    const [actorName, setActorName] = useState('');
    const [role, setRole] = useState('');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const [trigger, setTrigger] = useState<SimTrigger>('mention');
    const [labels, setLabels] = useState('');

    const result = simulatePolicy(draft, {
        actorKind,
        actorName,
        role,
        kind,
        trigger,
        labels: labels.split(',').map((label) => label.trim()).filter(Boolean),
    });

    return (
        <div className="grid gap-8">
            <Notice tone="info" title="Answers from the draft">
                This mirrors the server's policy checks in the same order. It never creates a job and never calls the API.
            </Notice>

            <Section title="The proposed job" hint="Who starts it, what kind of item it is, and how it reaches the bot.">
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField label="Who is acting" value={actorKind} options={ACTORS} onChange={(value) => value && setActorKind(value)} />
                    <TextField
                        label="Name (for the project list)"
                        value={actorName}
                        placeholder="alice"
                        onChange={setActorName}
                        hint={draft.actorMode === 'listed' ? `The project currently accepts only: ${draft.actors.join(', ') || 'nobody'}.` : 'Not needed while anyone with write access may start work.'}
                    />
                    <SelectField
                        label="Target kind"
                        value={kind}
                        options={[
                            { value: 'issue', label: 'Issue' },
                            { value: 'pull_request', label: 'Pull request' },
                        ]}
                        onChange={(value) => value && setKind(value)}
                    />
                    <SelectField label="How it starts" value={trigger} options={TRIGGERS} onChange={(value) => value && setTrigger(value)} />
                    <SelectField
                        label="Role"
                        value={role}
                        options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))}
                        clearLabel="Infer from the kind and labels"
                        onChange={(value) => setRole(value)}
                    />
                    <TextField label="Labels on the item" value={labels} placeholder="bug, ready" onChange={setLabels} hint="Comma separated. The “agent-review” label infers the triage role." />
                </div>
            </Section>

            <Section title="Verdict">
                <Notice tone={result.allowed ? 'ok' : 'err'} title={result.allowed ? 'A job would be allowed' : `Refused by the “${result.decidingRule}” rule`}>
                    {result.reason}
                </Notice>
                <ol className="grid gap-2">
                    {result.steps.map((step) => (
                        <li key={step.rule} className="flex items-start gap-2 rounded-lg border p-3">
                            {step.ok ? (
                                <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Passes" />
                            ) : (
                                <CircleXIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Fails" />
                            )}
                            <div className="min-w-0">
                                <p className="text-sm font-medium">{step.rule}</p>
                                <p className="text-xs text-muted-foreground">{step.detail}</p>
                            </div>
                        </li>
                    ))}
                </ol>
                <Field hint="This job would run as this role. The role picker above wins when set.">
                    <p className="text-sm">Role: <strong>{ROLE_LABELS[result.role] ?? result.role}</strong></p>
                </Field>
            </Section>
        </div>
    );
}
