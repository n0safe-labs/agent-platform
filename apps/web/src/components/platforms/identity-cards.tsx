import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { LoadingButton, Notice, SelectField, UserAvatar, toast } from '@/components/app/kit';
import { apiBaseUrl, orpc } from '@/lib/api';

const avatarFor = (pluginId: string | undefined, login: string) => (pluginId === 'github' ? `https://github.com/${login}.png?size=64` : null);

/** The account the bot speaks as: the host's own bot account by default, or a real account an administrator connects. */
export function SpeakerCard({ pluginId, pluginName, speaksAs, speakerLogin, botName, canWrite, onChanged }: {
    pluginId: string; pluginName: string; speaksAs: 'app' | 'account'; speakerLogin: string; botName: string; canWrite: boolean; onChanged: () => void;
}) {
    const disconnect = useMutation(
        orpc.codeHost.disconnectSpeaker.mutationOptions({
            onSuccess: () => { toast.success(`${botName} speaks with its own identity again`); onChanged(); },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Card>
            <CardHeader>
                <CardTitle>Who it speaks as</CardTitle>
                <CardDescription>Comments, reactions and pull requests appear to come from this account.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    {speaksAs === 'account' ? <UserAvatar name={speakerLogin} src={avatarFor(pluginId, speakerLogin)} /> : null}
                    <div className="min-w-0">
                        <p className="font-medium">{speakerLogin}</p>
                        <p className="max-w-prose text-xs text-muted-foreground">
                            {speaksAs === 'account'
                                ? `A connected ${pluginName} account. Git pushes still use short-lived, per-repository credentials.`
                                : `${botName} uses its own bot identity. To have it appear as a real user (a dedicated account you created for it), connect that account: sign in to ${pluginName} as that account in this browser first.`}
                        </p>
                    </div>
                </div>
                {speaksAs === 'account' ? (
                    <LoadingButton variant="destructive" disabled={!canWrite} loading={disconnect.isPending} onClick={() => disconnect.mutate({})}>Disconnect</LoadingButton>
                ) : (
                    <Button asChild disabled={!canWrite}>
                        <a href={`${apiBaseUrl}/plugins/${pluginId}/speaker/start`} aria-disabled={!canWrite} className={canWrite ? undefined : 'pointer-events-none opacity-50'}>Connect an account</a>
                    </Button>
                )}
            </CardContent>
        </Card>
    );
}

/** Link the real account whose assignment triggers the bot (some hosts cannot assign an App's own bot account). */
export function AssigneeCard({ platform, pluginName, assignee, botName, canWrite, onChanged }: { platform?: string; pluginName: string; assignee: { login: string; id: number | string } | null; botName: string; canWrite: boolean; onChanged: () => void }) {
    const [choice, setChoice] = useState<number | ''>('');
    const people = useQuery({ ...orpc.codeHost.people.queryOptions({ input: { platform } }), enabled: !assignee });
    const set = useMutation(
        orpc.codeHost.setAssignee.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.bot.assignee ? `Assigning to ${result.bot.assignee.login} now hands work to ${botName}` : 'Machine user unlinked');
                setChoice('');
                onChanged();
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    return (
        <Card>
            <CardHeader>
                <CardTitle>Assign work to the bot</CardTitle>
                <CardDescription>{pluginName} does not let you assign issues to an App. Link a real account (a “machine user”) and assigning issues to it triggers the bot.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {assignee ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                            <UserAvatar name={assignee.login} src={avatarFor(platform, assignee.login)} />
                            <div>
                                <p className="font-medium">{assignee.login}</p>
                                <p className="text-xs text-muted-foreground">Assign issues and PRs to this account to hand them to {botName}.</p>
                            </div>
                        </div>
                        <LoadingButton variant="destructive" disabled={!canWrite} loading={set.isPending} onClick={() => set.mutate({ platform, personId: null })}>Unlink</LoadingButton>
                    </div>
                ) : people.isLoading ? (
                    <Skeleton className="h-9" />
                ) : !people.data?.people.length ? (
                    <Notice tone="info">No candidates found yet. Install the bot on a repository and add a second account as a collaborator to use as the machine user.</Notice>
                ) : (
                    <div className="flex flex-wrap items-end gap-3">
                        <SelectField
                            className="min-w-60 flex-1"
                            label="Machine user"
                            value={choice}
                            placeholder={`Choose a ${pluginName} account…`}
                            disabled={!canWrite}
                            options={people.data.people.flatMap((person) => (typeof person.id === 'number' ? [{ value: person.id, label: person.login }] : []))}
                            onChange={setChoice}
                            hint="Pick a dedicated account, not a teammate: anything assigned to it is handed to the bot."
                        />
                        <LoadingButton disabled={!canWrite || choice === ''} loading={set.isPending} onClick={() => choice !== '' && set.mutate({ platform, personId: choice })}>Link account</LoadingButton>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
