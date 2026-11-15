import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, KeyValue, Notice, SelectField, SwitchField, TextField } from '@/components/app/kit';
import { Section } from '@/components/projects/section';
import { testTrigger, TRIGGER_EVENTS, type ActorKind, type TriggerTestEvent } from '@/components/projects/capabilities-model';
import type { Draft } from '@/components/projects/types';
import { orpc } from '@/lib/api';

const ACTORS: Array<{ value: ActorKind; label: string }> = [
    { value: 'trusted', label: 'Owner, member or collaborator' },
    { value: 'listed', label: 'Person on the project list' },
    { value: 'stranger', label: 'Stranger (no write access)' },
];

/** Paste a webhook-shaped fixture and see which trigger fires, with what role, and what the policy says next. */
export function TriggerTester({ draft, where }: { draft: Draft; where: { platform: string } }) {
    const textId = useId();
    const host = useQuery(orpc.codeHost.status.queryOptions({ input: { platform: where.platform } }));
    const bot = host.data?.bot;
    const [event, setEvent] = useState<TriggerTestEvent>('issue_comment.created');
    const [actorKind, setActorKind] = useState<ActorKind>('trusted');
    const [actorName, setActorName] = useState('');
    const [labels, setLabels] = useState('');
    const [appliedLabel, setAppliedLabel] = useState('');
    const [text, setText] = useState('');
    const [assignedToBot, setAssignedToBot] = useState(true);

    const result = testTrigger(
        draft,
        {
            triggerLabel: bot?.triggerLabel ?? 'agent-ready',
            mentionHandles: bot?.mentionHandles ?? [],
            reviewLabel: bot?.triageLabel ?? 'agent-review',
            botAssignee: Boolean(bot?.assignee),
        },
        {
            event,
            actorKind,
            actorName,
            labels: labels.split(',').map((label) => label.trim()).filter(Boolean),
            appliedLabel,
            text,
            assignedToBot,
        },
    );

    const tone = !result.fired ? 'plain' : result.policy?.allowed === false ? 'warn' : 'ok';

    return (
        <Section title="Try a trigger" hint="A local replay of one event. Nothing is sent, no job is created, and nothing is saved.">
            <div className="grid gap-4 sm:grid-cols-2">
                <SelectField label="Event" value={event} options={[...TRIGGER_EVENTS]} onChange={(value) => value && setEvent(value)} />
                <SelectField label="Who is acting" value={actorKind} options={ACTORS} onChange={(value) => value && setActorKind(value)} />
                <TextField label="Actor login" value={actorName} placeholder="alice" onChange={setActorName} />
                <TextField label="Labels on the item" value={labels} placeholder="bug, ready" onChange={setLabels} hint="Comma separated." />
                <TextField label="Label being applied" value={appliedLabel} placeholder={bot?.triggerLabel ?? 'agent-ready'} onChange={setAppliedLabel} hint="Only used by the “Label applied” event." />
                <SwitchField checked={assignedToBot} onChange={setAssignedToBot} label="Assigned to the bot" hint={bot?.assignee ? `The bot account is ${bot.assignee.login}.` : 'No bot account is linked for assignment.'} />
            </div>
            <Field label="Event text" htmlFor={textId} hint={bot ? `Issue body or comment. The bot answers to ${bot.mentionHandles.join(', ') || 'no handle yet'}.` : 'Issue body or comment.'}>
                <Textarea
                    id={textId}
                    rows={4}
                    className="resize-y font-mono text-xs"
                    value={text}
                    placeholder={`@${bot?.handle ?? 'bot'} fix the failing test`}
                    onChange={(change) => setText(change.target.value)}
                />
            </Field>

            <Notice
                tone={tone}
                title={result.fired ? `Fires: ${result.trigger}` : 'No trigger'}
            >
                {result.reason}
            </Notice>

            {result.fired ? (
                <div className="grid gap-3 rounded-lg border p-3">
                    <KeyValue
                        items={[
                            ['Role', result.role ?? '—'],
                            ['Target', result.kind === 'pull_request' ? 'Pull request' : 'Issue'],
                            ['Autonomy', result.autonomy === 'autonomous' ? 'Fully autonomous' : 'Interactive'],
                            ['Mentioned', result.mentionMatched.join(', ') || '—'],
                        ]}
                    />
                    {result.policy ? (
                        <Notice tone={result.policy.allowed ? 'ok' : 'err'} title={result.policy.allowed ? 'The policy would accept it' : `The policy would refuse it: ${result.policy.decidingRule}`}>
                            {result.policy.reason}
                        </Notice>
                    ) : null}
                </div>
            ) : null}
        </Section>
    );
}
