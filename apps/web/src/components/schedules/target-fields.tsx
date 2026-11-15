import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, TextField } from '@/components/app/kit';
import type { TargetFields, TargetKind } from '@/lib/review-target';

/** The inputs for one kind of target: the same fields, labels and hints as the Reviews form. */
export function TargetFieldsInput({ kind, fields, onChange }: { kind: TargetKind; fields: TargetFields; onChange: (patch: Partial<TargetFields>) => void }) {
    switch (kind) {
        case 'url':
            return <TextField label="Link" hint="Any pull request, issue, commit, release or compare link from a platform you connected." placeholder="https://github.com/owner/repo/pull/103" value={fields.url} onChange={(url) => onChange({ url })} />;
        case 'ticket':
        case 'pull_request':
            return <TextField label={kind === 'ticket' ? 'Ticket number' : 'Pull request number'} inputMode="numeric" placeholder="123" value={fields.number} onChange={(number) => onChange({ number })} />;
        case 'release':
            return (
                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField label="Release tag" placeholder="v1.4.0" value={fields.tag} onChange={(tag) => onChange({ tag })} />
                    <TextField label="Previous tag (optional)" hint="Left empty, the agent finds the release before it." placeholder="v1.3.2" value={fields.previousTag} onChange={(previousTag) => onChange({ previousTag })} />
                </div>
            );
        case 'range':
            return (
                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField label="Base" hint="Branch, tag or commit to compare from." placeholder="main" value={fields.base} onChange={(base) => onChange({ base })} />
                    <TextField label="Head" hint="Branch, tag or commit to compare to." placeholder="feature/login" value={fields.head} onChange={(head) => onChange({ head })} />
                </div>
            );
        case 'commits':
            return (
                <Field label="Commits" hint="Commit ids separated by spaces, commas or new lines.">
                    <Textarea rows={3} value={fields.commits} placeholder="a1b2c3d e4f5a6b" onChange={(event) => onChange({ commits: event.target.value })} />
                </Field>
            );
        case 'repository':
            return (
                <div className="grid gap-4 sm:grid-cols-2">
                    <TextField label="Branch, tag or commit (optional)" hint="Left empty, the default branch." placeholder="main" value={fields.ref} onChange={(ref) => onChange({ ref })} />
                    <Field label="Only these paths (optional)" hint="One per line. Left empty, the whole repository.">
                        <Textarea rows={3} value={fields.paths} placeholder={'src/checkout\npackages/api'} onChange={(event) => onChange({ paths: event.target.value })} />
                    </Field>
                </div>
            );
        case 'diff':
            return (
                <>
                    <TextField label="Title (optional)" maxLength={200} value={fields.title} onChange={(title) => onChange({ title })} />
                    <Field label="Patch" hint="A unified diff.">
                        <Textarea rows={6} className="font-mono text-xs" value={fields.patch} onChange={(event) => onChange({ patch: event.target.value })} />
                    </Field>
                </>
            );
        case 'text':
            return (
                <>
                    <TextField label="Title" maxLength={200} value={fields.title} onChange={(title) => onChange({ title })} />
                    <Field label="Document">
                        <Textarea rows={6} value={fields.body} onChange={(event) => onChange({ body: event.target.value })} />
                    </Field>
                </>
            );
        case 'task':
            return <p className="text-sm text-muted-foreground">No target: what you write in the instruction is the whole task.</p>;
    }
}
