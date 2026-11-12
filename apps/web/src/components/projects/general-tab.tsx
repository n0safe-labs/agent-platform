import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Field, Notice, SelectField, SwitchField, CheckboxGroup } from '@/components/app/kit';
import { Tabs, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { ROLE_OPTIONS } from '@/components/policy-fields';
import { Section } from '@/components/projects/section';
import type { TabProps } from '@/components/projects/types';
import { useReachable } from '@/components/links/shared';
import { orpc } from '@/lib/api';

/** Enabled switch, where the code lives, and which kinds of work the bot may take. */
export function GeneralTab({ draft, set, where, platforms }: TabProps) {
    const sourcePlatform = platforms.find((platform) => platform.id === where.platform);
    const canSelf = Boolean(sourcePlatform?.provides.includes('code-host'));
    const codePlatforms = platforms.filter((platform) => platform.provides.includes('code-host') && platform.enabled && platform.configured);
    const bound = draft.codeMode === 'bound';
    const repositories = useQuery({
        ...orpc.codeHost.repositories.queryOptions({ input: { platform: draft.codePlugin } }),
        enabled: bound && Boolean(draft.codePlugin),
    });
    const branches = useQuery({
        ...orpc.codeHost.branches.queryOptions({ input: { platform: draft.codePlugin, repositoryFullName: draft.codeRepository } }),
        enabled: bound && Boolean(draft.codePlugin && draft.codeRepository),
    });
    // Linked code targets (write) come first; any repository the bot can reach stays selectable.
    const linked = useReachable(where.platform, where.id, 'code-write').targets.filter((target) => target.kind === 'repository' && target.platform === draft.codePlugin);
    const repoOptions = (repositories.data?.repositories ?? []).map((repo) => ({ value: repo.fullName, label: repo.fullName })).filter((option) => !linked.some((target) => target.scope === option.value));
    repoOptions.unshift(...linked.map((target) => ({ value: target.scope, label: `${target.scope} (linked: ${target.via.join(', ')})` })));
    // A stored repository stays selectable while the list loads or if the bot lost sight of it.
    if (draft.codeRepository && !repoOptions.some((option) => option.value === draft.codeRepository)) repoOptions.unshift({ value: draft.codeRepository, label: draft.codeRepository });

    return (
        <div className="grid gap-8">
            <SwitchField checked={draft.enabled} onChange={(enabled) => set({ enabled })} label="Enabled" hint="Turn the bot on or off for this project." />

            <Section
                title="Code repository"
                hint={canSelf ? `${sourcePlatform?.name} hosts code too, so by default the work is applied to this very project. Choose another repository to chain them.` : `${sourcePlatform?.name ?? 'This platform'} has no code of its own: choose the repository the work is applied against.`}
            >
                {canSelf ? (
                    <Tabs value={draft.codeMode} onValueChange={(value) => set({ codeMode: value as 'self' | 'bound' })}>
                        <TabsList>
                            <TabsTrigger value="self">This project</TabsTrigger>
                            <TabsTrigger value="bound">Another repository</TabsTrigger>
                        </TabsList>
                    </Tabs>
                ) : null}
                {bound ? (
                    codePlatforms.length ? (
                        <div className="grid gap-4 sm:grid-cols-3">
                            <SelectField
                                label="Code platform"
                                value={draft.codePlugin}
                                options={codePlatforms.map((platform) => ({ value: platform.id, label: platform.name }))}
                                onChange={(codePlugin) => set({ codePlugin, codeRepository: '', codeBranch: '' })}
                            />
                            <SelectField
                                label="Repository"
                                value={draft.codeRepository}
                                placeholder={repositories.isLoading ? 'Loading…' : 'Choose a repository'}
                                options={repoOptions}
                                onChange={(codeRepository) => set({ codeRepository, codeBranch: '' })}
                            />
                            <SelectField
                                label="Pull requests target"
                                value={draft.codeBranch}
                                clearLabel="The repository's default branch"
                                options={(branches.data?.branches ?? []).map((branch) => ({ value: branch, label: branch }))}
                                onChange={(codeBranch) => set({ codeBranch })}
                                disabled={!draft.codeRepository}
                            />
                        </div>
                    ) : (
                        <Notice tone="warn" title="No code platform is connected">
                            Connect a bot on a platform that hosts code first. <Link to="/bot" className="underline">Set up a bot</Link>
                        </Notice>
                    )
                ) : null}
            </Section>

            <Section title="What it may take" hint="Anything outside this is refused, whether it arrives by tag, label, assignment or the Assign work button.">
                <Field label="Work">
                    <CheckboxGroup options={[...ROLE_OPTIONS]} value={draft.roles} onChange={(roles) => set({ roles })} />
                    {!draft.roles.length ? <p className="text-xs text-destructive">Pick at least one.</p> : null}
                </Field>
            </Section>
        </div>
    );
}
