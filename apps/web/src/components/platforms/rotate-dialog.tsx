import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLinkIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { LoadingButton, Notice, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { ConfigFieldInput, isMissing } from './config-fields';
import type { HostStatus } from './types';

/** Replace the credentials of the connected bot: created on the platform, uploaded here, verified there, then swapped in. */
export function RotateDialog({ platform, pluginName, rotate, onClose, onDone }: { platform: string; pluginName: string; rotate: NonNullable<HostStatus['rotate']>; onClose: () => void; onDone: (warnings: string[]) => void }) {
    const queryClient = useQueryClient();
    const [values, setValues] = useState<Record<string, string>>({});
    const submit = useMutation(
        orpc.codeHost.rotateCredentials.mutationOptions({
            onSuccess: ({ bot, warnings }) => {
                toast.success(`${bot.name}: the new credentials are in use`);
                void invalidateRouters(queryClient, 'codeHost');
                onDone(warnings);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const missing = isMissing(rotate.fields, values);

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Replace the bot's credentials</DialogTitle>
                    <DialogDescription>Use this when they were lost, leaked, expired or the database was reset. What is in use is only replaced when the new value is proven on {pluginName}.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <Notice tone="info" title={`Step 1, on ${pluginName}`}>
                        <ol className="mt-1.5 grid list-decimal gap-1.5 pl-5">
                            {rotate.instructions.map((step) => <li key={step}>{step}</li>)}
                        </ol>
                    </Notice>
                    {rotate.links.length ? (
                        <div className="flex flex-wrap gap-2">
                            {rotate.links.map((link, index) => (
                                <Button key={link.url} asChild variant={index === 0 ? 'default' : 'outline'}>
                                    <a href={link.url} target="_blank" rel="noreferrer">{link.label}<ExternalLinkIcon /></a>
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    {rotate.fields.map((field) => (
                        <ConfigFieldInput key={field.key} field={field} labelPrefix="Step 2: " value={values[field.key] ?? ''} onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))} />
                    ))}
                    {submit.isError ? <Notice tone="err" title="The new credentials were not accepted">{submit.error.message}</Notice> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton disabled={missing} loading={submit.isPending} onClick={() => submit.mutate({ platform, values })}>Replace credentials</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
