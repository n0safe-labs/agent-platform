import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { BrainIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import type { Target } from './types';

/**
 * One action that turns a repository into durable project knowledge: an onboarding job reads it, writes a
 * "Repository profile" page and saves the commands/conventions/pitfalls as repository-scoped memories.
 */
export function LearnRepository({ projects }: { projects: Target[] }) {
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const [project, setProject] = useState('');
    const [repository, setRepository] = useState('');
    const [notes, setNotes] = useState('');
    const [error, setError] = useState<string | null>(null);

    const playbooks = useQuery({
        ...orpc.playbooks.list.queryOptions({ input: {} }),
        enabled: open,
        retry: false,
    });
    const onboard = useMemo(() => (playbooks.data?.playbooks ?? []).find((playbook) => playbook.slug === 'onboard-repository' && playbook.enabled), [playbooks.data]);

    const run = useMutation(
        orpc.playbooks.run.mutationOptions({
            onSuccess: (result) => {
                toast.success('Learning job started');
                setOpen(false);
                void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
            },
            onError: (failure) => {
                setError(failure.message);
                toast.error(failure.message);
            },
        }),
    );

    const choices = projects.map((target) => ({ value: target.platform + ':' + target.id, label: `${target.platformName}: ${target.label}` }));
    const selected = projects.find((target) => `${target.platform}:${target.id}` === project);

    const submit = () => {
        setError(null);
        if (!onboard) {
            setError('The onboarding playbook is not available (it may be turned off).');
            return;
        }
        const codeRepository = repository.trim() || selected?.id || '';
        if (!codeRepository) {
            setError('Name the repository to learn.');
            return;
        }
        run.mutate({ id: onboard.id, variables: { repository: codeRepository, ...(notes.trim() ? { notes: notes.trim() } : {}) } });
    };

    return (
        <>
            <Button variant="outline" onClick={() => { setOpen(true); setProject(projects[0] ? `${projects[0].platform}:${projects[0].id}` : ''); setRepository(projects[0]?.id ?? ''); }}>
                <BrainIcon />Learn a repository
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Learn a repository</DialogTitle>
                        <DialogDescription>
                            An agent reads the repository once and writes a profile into the project’s notes plus durable memories (commands, conventions, pitfalls) scoped to that repository. Later runs get this context automatically.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Project" htmlFor="learn-project" hint="Where the notes and memories belong.">
                            <SelectField label="" value={project} options={choices} onChange={(value) => { const next = String(value); setProject(next); const found = projects.find((target) => `${target.platform}:${target.id}` === next); if (found) setRepository(found.id); }} />
                        </Field>
                        <Field label="Repository to learn" htmlFor="learn-repository" hint="Usually the project itself; set another repository when the code lives elsewhere.">
                            <Input id="learn-repository" value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="owner/name" />
                        </Field>
                        <Field label="What should it stress?" htmlFor="learn-notes" hint="Optional: for example “how releases are cut”, “the payments module”.">
                            <Textarea id="learn-notes" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
                        </Field>
                        {playbooks.isError ? <Notice tone="warn" title="Could not load the onboarding playbook">{playbooks.error.message}</Notice> : null}
                        {error ? <Notice tone="err" title="Could not start learning">{error}</Notice> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <LoadingButton loading={run.isPending} disabled={!onboard || !repository.trim()} onClick={submit}>Start learning job</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
