import { useQuery } from '@tanstack/react-query';
import { Field, CheckboxGroup, SwitchField } from '@/components/app/kit';
import { Combobox } from '@/components/typed/combobox';
import { Tabs, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { KIND_OPTIONS, LabelPicker } from '@/components/policy-fields';
import { Section } from '@/components/projects/section';
import { TriggerTester } from '@/components/projects/trigger-tester';
import type { TabProps } from '@/components/projects/types';
import { orpc } from '@/lib/api';

/** How work starts, who may start it, and which items qualify. */
export function TriggersTab({ draft, set, where }: TabProps) {
    const host = useQuery(orpc.codeHost.status.queryOptions({ input: { platform: where.platform } }));
    const labels = useQuery(orpc.codeHost.labels.queryOptions({ input: { platform: where.platform, repositoryFullName: where.id } }));
    const people = useQuery(orpc.codeHost.people.queryOptions({ input: { platform: where.platform } }));
    const bot = host.data?.bot ?? null;
    const reviewer = draft.roles.includes('code_reviewer');
    const solver = draft.roles.includes('issue_solver');
    const prs = draft.kinds.includes('pull_request');

    return (
        <div className="grid gap-8">
            <Section title="On" hint="The kinds of item the bot may work on.">
                <Field>
                    <CheckboxGroup options={[...KIND_OPTIONS]} value={draft.kinds} onChange={(kinds) => set({ kinds })} />
                    {!draft.kinds.length ? <p className="text-xs text-destructive">Pick at least one.</p> : null}
                </Field>
            </Section>

            <Section title="How work starts" hint={bot ? `Ways people can hand work to ${bot.name}.` : undefined}>
                <SwitchField checked={draft.allowMention} onChange={(allowMention) => set({ allowMention })} label={bot ? <>Tagging <code>{bot.handle}</code></> : 'Tagging the bot'} hint="In an issue, a comment or a pull request." />
                <SwitchField checked={draft.allowLabel} onChange={(allowLabel) => set({ allowLabel })} label={bot ? <>The <code>{bot.triggerLabel}</code> label</> : 'The bot label'} hint="Applying the label hands the item over." />
                <SwitchField
                    checked={draft.allowAssignment && Boolean(bot?.assignee)}
                    disabled={!bot?.assignee}
                    onChange={(allowAssignment) => set({ allowAssignment })}
                    label={bot?.assignee ? <>Assigning to <code>{bot.assignee.login}</code></> : 'Assigning the bot'}
                    hint={bot?.assignee ? 'Only people who can assign on the project can do this.' : 'Link a machine user on the Bot page first.'}
                />
                <SwitchField checked={draft.onOpened} onChange={(onOpened) => set({ onOpened })} disabled={!solver} label="Start on every new issue" hint={solver ? 'Without anyone asking. Use with care on busy projects.' : 'Turn on “Solve issues” in General first.'} />
                <SwitchField checked={draft.followReplies} onChange={(followReplies) => set({ followReplies })} label="Keep going when people reply" hint="A comment from an authorized person on a thread the bot already worked on continues the work, without a new tag. Each reply starts a job, so it counts against the limits." />
                <SwitchField checked={reviewer && prs && draft.autoReview} disabled={!reviewer || !prs} onChange={(autoReview) => set({ autoReview })} label="Review every new pull request" hint={reviewer ? 'Otherwise it only reviews when asked.' : 'Turn on “Review pull requests” in General first.'} />
                <Field label="Comment command" hint="A comment starting with this text hands the item to the bot. Leave empty for the platform default.">
                    <Combobox
                        value={draft.commentCommand}
                        onChange={(commentCommand) => set({ commentCommand: commentCommand.slice(0, 100) })}
                        options={['/agent', '/bot', '/ai', '/solve', '/review'].map((value) => ({ value }))}
                        allowCustom
                        clearLabel="Use the platform default"
                        placeholder="Platform default"
                        searchPlaceholder="Pick one or type your own"
                        customLabel={(text) => `Use “${text.startsWith('/') ? text : `/${text}`}”`}
                        aria-label="Comment command"
                    />
                </Field>
            </Section>

            <Section title="Who may start work">
                <Tabs value={draft.actorMode} onValueChange={(value) => set({ actorMode: value as 'trusted' | 'listed' })}>
                    <TabsList>
                        <TabsTrigger value="trusted">Anyone with write access</TabsTrigger>
                        <TabsTrigger value="listed">Only these people</TabsTrigger>
                    </TabsList>
                </Tabs>
                {draft.actorMode === 'listed' ? (
                    <>
                        <CheckboxGroup
                            options={(people.data?.people ?? []).map((person) => ({ value: person.login, label: person.login }))}
                            value={draft.actors}
                            onChange={(actors) => set({ actors })}
                            empty="No collaborators found."
                        />
                        {!draft.actors.length ? <p className="text-xs text-destructive">Pick at least one person.</p> : null}
                    </>
                ) : (
                    <p className="text-xs text-muted-foreground">Owners, members and collaborators. Strangers on public repositories never can.</p>
                )}
            </Section>

            <Section title="Which items" hint="Narrow the work by label. Leave both empty to allow every item.">
                <LabelPicker label="Only items with one of these labels" labels={labels.data?.labels ?? []} value={draft.requireLabels} onChange={(requireLabels) => set({ requireLabels })} />
                <LabelPicker label="Never items with any of these labels" labels={labels.data?.labels ?? []} value={draft.blockLabels} onChange={(blockLabels) => set({ blockLabels })} />
            </Section>

            <TriggerTester draft={draft} where={where} />
        </div>
    );
}
