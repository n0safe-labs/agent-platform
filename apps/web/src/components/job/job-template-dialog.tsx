import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CopyPlusIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, SelectField, toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/format';
import { canTemplate, templateCreatePayload, templateFromJob, type JobTemplate } from '@/lib/job-template';

const ROLES = Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }));

/**
 * "New job like this": a finished job prefills the repository, the item, the prompt and the harness (the agent provider),
 * all editable. The payload carries an idempotency key derived from the edits, so a double submit returns the job it
 * already queued instead of starting a second run.
 */
export function JobTemplateAction({ job, canWrite }: { job: JobDetail; canWrite: boolean }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const source = templateFromJob(job);
    const [draft, setDraft] = useState<JobTemplate | null>(source);
    const create = useMutation(
        orpc.agentJobs.create.mutationOptions({
            onSuccess: ({ job: created, created: isNew }) => {
                toast[isNew ? 'success' : 'info'](isNew ? 'Job created from the template' : 'That template is already queued');
                void invalidateRouters(queryClient, 'agentJobs');
                setOpen(false);
                void navigate({ to: '/jobs/$jobId', params: { jobId: created.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    if (!canTemplate(job)) return null;
    const template = draft ?? source;

    const show = () => {
        setDraft(templateFromJob(job));
        setOpen(true);
    };
    const set = (patch: Partial<JobTemplate>) => template && setDraft({ ...template, ...patch });

    return (
        <>
            <Button variant="outline" size="sm" disabled={!canWrite} title={canWrite ? 'Start a new job from this one' : 'Read-only access'} onClick={show}>
                <CopyPlusIcon />New job like this
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>New job from this one</DialogTitle>
                        <DialogDescription>The repository, item, prompt and harness are prefilled. Edit anything before starting.</DialogDescription>
                    </DialogHeader>
                    {template ? (
                        <div className="grid gap-4">
                            <Field label="Repository or project" hint="The work scope the new job belongs to.">
                                <Input value={template.repositoryFullName} maxLength={300} onChange={(event) => set({ repositoryFullName: event.target.value })} />
                            </Field>
                            <Field label="Item" hint={`${template.targetType === 'pull_request' ? 'Pull/merge request' : 'Issue'} #${template.issueNumber} — the number is fixed by the source job.`}>
                                <Input value={template.issueTitle} maxLength={500} onChange={(event) => set({ issueTitle: event.target.value })} />
                            </Field>
                            <Field label="Prompt" hint="What the agent should do this time. Empty means the generated prompt from the policy.">
                                <Textarea value={template.prompt} rows={6} maxLength={20_000} onChange={(event) => set({ prompt: event.target.value })} />
                            </Field>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Field label="Harness / agent provider" hint="Empty uses the repository policy's provider.">
                                    <Input value={template.agentProvider} maxLength={64} onChange={(event) => set({ agentProvider: event.target.value })} />
                                </Field>
                                <SelectField label="Role" value={template.role} options={ROLES} onChange={(value) => value && set({ role: value as JobTemplate['role'] })} />
                            </div>
                            <Field label="Priority" hint="Higher runs first; ties run oldest first.">
                                <Input
                                    type="number"
                                    min={-1000}
                                    max={1000}
                                    value={template.priority}
                                    onChange={(event) => set({ priority: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : 0 })}
                                />
                            </Field>
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">Only a finished job can be used as a template.</p>
                    )}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <LoadingButton
                            loading={create.isPending}
                            disabled={!template || !template.repositoryFullName.trim()}
                            onClick={() => template && create.mutate(templateCreatePayload(job.id, template))}
                        >
                            <CopyPlusIcon />Start the job
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
