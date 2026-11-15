import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MessageSquareTextIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { Field, LoadingButton, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';

type Kind = 'note' | 'question' | 'warning';

/** Write to a running agent. There is no live push: it reads the message the next time it asks for context. */
export function TellAgent({ jobId, canWrite, bare = false, onSent }: { jobId: string; canWrite: boolean; /** No card around it: for a popover. */ bare?: boolean; onSent?: () => void }) {
    const [kind, setKind] = useState<Kind>('note');
    const [body, setBody] = useState('');
    const say = useMutation(
        orpc.agentJobs.steer.mutationOptions({
            onSuccess: () => {
                toast.success('Sent. The agent reads it when it next asks for context.');
                setBody('');
                onSent?.();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const send = () => {
        const text = body.trim();
        if (text) say.mutate({ jobId, text: text.slice(0, 1000), kind });
    };
    const form = (
        <>
<ToggleGroup type="single" variant="outline" size="sm" value={kind} onValueChange={(value) => { if (value) setKind(value as Kind); }}>
                    <ToggleGroupItem value="note">Note</ToggleGroupItem>
                    <ToggleGroupItem value="question">Question</ToggleGroupItem>
                    <ToggleGroupItem value="warning">Warning</ToggleGroupItem>
                </ToggleGroup>
                <Field>
                    <Textarea
                        rows={3}
                        maxLength={1000}
                        value={body}
                        aria-label="Message to this agent"
                        placeholder="The staging login is the one in the notes. Skip the payment page, it is down."
                        onChange={(event) => setBody(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                                event.preventDefault();
                                send();
                            }
                        }}
                    />
                </Field>
                <div>
                    <LoadingButton loading={say.isPending} disabled={!canWrite || !body.trim()} title={canWrite ? undefined : 'Read-only access'} onClick={send}>Send to the agent</LoadingButton>
                </div>
        </>
    );
    if (bare) {
        return (
            <div className="grid gap-3">
                <div>
                    <p className="flex items-center gap-2 text-sm font-medium"><MessageSquareTextIcon className="size-4" />Tell this agent</p>
                    <p className="mt-1 text-xs text-muted-foreground">It reads this the next time it asks for context, so it may take a few minutes.</p>
                </div>
                {form}
            </div>
        );
    }
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base"><MessageSquareTextIcon className="size-4" />Tell this agent</CardTitle>
                <CardDescription>The agent does not get this at once: it reads it the next time it asks for context, so it may take a few minutes.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {form}
            </CardContent>
        </Card>
    );
}
