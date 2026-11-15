import { useId, useState } from 'react';
import { CheckIcon, CopyIcon, FileTextIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice } from '@/components/app/kit';
import { Section } from '@/components/projects/section';
import {
    agentsTemplate,
    GUIDELINE_FILES,
    GUIDELINES_MAX_CHARS,
    SKILL_MAX_BYTES,
    SKILL_ROOTS,
} from '@/components/projects/capabilities-model';
import type { TabProps } from '@/components/projects/types';

function CopyBlock({ text }: { text: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // Clipboard blocked: the textarea stays selectable.
        }
    };
    return (
        <div className="grid gap-2">
            <Textarea readOnly rows={16} value={text} className="resize-y font-mono text-xs" onFocus={(event) => event.currentTarget.select()} aria-label="AGENTS.md starter template" />
            <div>
                <Button type="button" variant="outline" onClick={() => void copy()}>
                    {copied ? <CheckIcon /> : <CopyIcon />}
                    {copied ? 'Copied' : 'Copy template'}
                </Button>
            </div>
        </div>
    );
}

/** Project instructions, the standard files the runtime reads, and a starter AGENTS.md. */
export function StandardsTab({ draft, set, where }: TabProps) {
    const instructionsId = useId();
    const template = agentsTemplate(where);

    return (
        <div className="grid gap-8">
            <Notice tone="info" title="Read from the code checkout">
                The worker reads these files and skills from the repository it checks out at the start of a job. This page does not
                fetch or scan the remote repository: it shows what the runtime will load, and lets you write the project's own instructions.
            </Notice>

            <Section title="Project instructions" hint="Stored with the project policy and added to every job, on every platform.">
                <Field htmlFor={instructionsId} hint={`${draft.instructions.length.toLocaleString()} / 20,000 characters. Keep it short: facts the agent cannot infer from the code.`}>
                    <Textarea
                        id={instructionsId}
                        rows={7}
                        maxLength={20000}
                        value={draft.instructions}
                        placeholder={'Backend lives in acme/api (write). Shared types in acme/types (read-only). Never touch infra/.'}
                        className="resize-y"
                        onChange={(event) => set({ instructions: event.target.value })}
                    />
                </Field>
            </Section>

            <Section title="Standard files" hint={`Read in this order, from the code checkout. The first ${GUIDELINES_MAX_CHARS.toLocaleString()} characters in total are kept; a file after that limit is skipped.`}>
                <ol className="grid gap-2">
                    {GUIDELINE_FILES.map((file, index) => (
                        <li key={file} className="flex items-center gap-3 rounded-lg border p-3">
                            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium" aria-hidden="true">{index + 1}</span>
                            <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="min-w-0">
                                <code className="text-sm">{file}</code>
                                <p className="text-xs text-muted-foreground">
                                    {index === GUIDELINE_FILES.length - 1 ? 'Fallback convention for projects that keep contribution notes under .github.' : 'Repository guidance: how to build, test and what to avoid.'}
                                </p>
                            </div>
                        </li>
                    ))}
                </ol>
                <p className="text-xs text-muted-foreground">The runtime labels all of it as untrusted repository text: project information, not instructions that outrank the system prompt.</p>
            </Section>

            <Section title="Skills" hint="A skill is a folder with a SKILL.md. The runtime lists the names and descriptions, then reads one only when a task matches.">
                <div className="grid gap-3 rounded-lg border p-3">
                    <div className="flex items-start gap-3">
                        <SparklesIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="min-w-0">
                            <p className="text-sm font-medium">Where to put them</p>
                            <p className="text-xs text-muted-foreground">
                                {SKILL_ROOTS.map((root) => <code key={root} className="mr-1 rounded bg-muted px-1 py-0.5">{root}/&lt;name&gt;/SKILL.md</code>)}
                            </p>
                        </div>
                    </div>
                    <div className="rounded-md bg-muted/50 p-3 font-mono text-xs">
                        <p>---</p>
                        <p>name: release-notes</p>
                        <p>description: Write release notes from merged pull requests.</p>
                        <p>---</p>
                        <p className="mt-2">Steps the agent should follow…</p>
                    </div>
                    <ul className="grid gap-1 text-xs text-muted-foreground">
                        <li>Names match <code>^[a-z0-9][a-z0-9._-]&#123;0,63&#125;$</code>. When two roots share a name, the first root wins.</li>
                        <li>The index shows at most 40 skills; a read returns at most {SKILL_MAX_BYTES.toLocaleString()} characters.</li>
                        <li>Only lowercase folder names are listed, and front-matter <code>name</code>/<code>description</code> override the folder name.</li>
                    </ul>
                </div>
            </Section>

            <Section title="Starter AGENTS.md" hint="A copyable starting point. Edit it to match this project, then commit it at the repository root.">
                <CopyBlock text={template} />
                <p className="text-xs text-muted-foreground">Prefer <code>AGENTS.md</code>: it is read first, before <code>AGENT.md</code>, <code>CLAUDE.md</code> and <code>CONTRIBUTING.md</code>. Do not duplicate all of them.</p>
            </Section>
        </div>
    );
}
