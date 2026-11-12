import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { LoadingButton, Notice, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';

export function InstallCard({ enabled }: { enabled: boolean }) {
    const queryClient = useQueryClient();
    const [url, setUrl] = useState('');
    const [sha256, setSha256] = useState('');
    const install = useMutation(
        orpc.plugins.install.mutationOptions({
            onSuccess: ({ plugin }) => { toast.success(`${plugin.name} installed (turned off until you enable it)`); setUrl(''); setSha256(''); void invalidateRouters(queryClient, 'plugins'); },
            onError: (error) => toast.error(error.message),
        }),
    );
    const valid = /^https:\/\//.test(url.trim()) && /^[0-9a-fA-F]{64}$/.test(sha256.trim());

    return (
        <Card>
            <CardHeader>
                <CardTitle>Add a plugin</CardTitle>
                <CardDescription>A plugin is a single JavaScript file (an ES module) that adds a platform (GitHub / GitLab / Jira style: a source of work and/or a code host), an AI provider, a harness (the agent's instructions) or a notifier.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {enabled ? (
                    <>
                        <Notice tone="warn" title="Plugins run with the server's full privileges">
                            Only install code you have read or trust. The file is downloaded over https and refused unless its SHA-256 matches the one you enter, so you install exactly what you reviewed. It starts turned off.
                        </Notice>
                        <TextField label="File address" type="url" placeholder="https://example.com/my-plugin/index.mjs" value={url} onChange={setUrl} />
                        <TextField label="SHA-256 of the file" placeholder="64 hexadecimal characters" spellCheck={false} value={sha256} onChange={setSha256} hint={<>Compute it with <code>sha256sum index.mjs</code>.</>} />
                        {install.isError ? <Notice tone="err" title="Could not install the plugin">{install.error.message}</Notice> : null}
                        <div>
                            <LoadingButton disabled={!valid} loading={install.isPending} onClick={() => install.mutate({ url: url.trim(), sha256: sha256.trim() })}>Install</LoadingButton>
                        </div>
                    </>
                ) : (
                    <Notice tone="info" title="Installing from the dashboard is off">
                        Set <code>PLUGINS_INSTALL_ENABLED=true</code> and <code>PLUGINS_DIR</code> on the server to allow it. Plugins already in the plugins folder are loaded at start-up either way.
                    </Notice>
                )}
            </CardContent>
        </Card>
    );
}
