import { useId, useState } from 'react';
import { FileIcon, FolderIcon, PlusIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, SelectField } from '@/components/app/kit';
import { PATH_KINDS, composePath, describePath, parsePath, pathProblem, type PathKind } from '@/lib/typed-patterns';

export interface PathPreset {
    label: string;
    patterns: string[];
}

/** Handy sets of rules, one click each, for the paths people most often allow or protect. */
export const BLOCK_PRESETS: PathPreset[] = [
    { label: 'Lock files', patterns: ['**/package-lock.json', '**/bun.lock', '**/yarn.lock', '**/pnpm-lock.yaml', '**/Cargo.lock', '**/poetry.lock'] },
    { label: 'CI and workflows', patterns: ['.github/', '.gitlab-ci.yml', '.circleci/'] },
    { label: 'Database migrations', patterns: ['migrations/', '**/migrations/**'] },
    { label: 'Environment files', patterns: ['**/.env', '**/.env.*'] },
    { label: 'Infrastructure', patterns: ['infra/', 'terraform/', 'k8s/'] },
];

export const ALLOW_PRESETS: PathPreset[] = [
    { label: 'Source', patterns: ['src/'] },
    { label: 'Tests', patterns: ['**/*.test.*', '**/*.spec.*', 'tests/'] },
    { label: 'Documentation', patterns: ['docs/', '**/*.md'] },
];

const icon = (pattern: string) => (['folder'].includes(parsePath(pattern).kind) ? FolderIcon : FileIcon);

/**
 * File path rules as a builder: choose what kind of rule it is (a folder, a file type, one file…), fill in the value, add.
 * The list shows each rule in words with its real pattern next to it. Replaces a text box of patterns one per line.
 */
export function PathList({
    label,
    hint,
    value,
    onChange,
    presets = [],
    disabled,
}: {
    label: string;
    hint?: React.ReactNode;
    value: string[];
    onChange: (value: string[]) => void;
    presets?: PathPreset[];
    disabled?: boolean;
}) {
    const id = useId();
    const [kind, setKind] = useState<PathKind>('folder');
    const [text, setText] = useState('');
    const [problem, setProblem] = useState<string | null>(null);
    const meta = PATH_KINDS.find((entry) => entry.value === kind) ?? PATH_KINDS[0];

    const addAll = (patterns: string[]) => {
        const fresh = patterns.filter((pattern) => !value.some((entry) => entry.toLowerCase() === pattern.toLowerCase()));
        if (fresh.length) onChange([...value, ...fresh]);
    };
    const add = () => {
        const pattern = composePath(kind, text);
        const reason = pathProblem(pattern);
        if (reason) return setProblem(reason);
        if (value.some((entry) => entry.toLowerCase() === pattern.toLowerCase())) return setProblem('Already in the list');
        setProblem(null);
        setText('');
        onChange([...value, pattern]);
    };

    return (
        <Field label={label} hint={hint} htmlFor={id}>
            {value.length ? (
                <ul className="grid gap-1" aria-label={label}>
                    {value.map((pattern) => {
                        const Icon = icon(pattern);
                        return (
                            <li key={pattern} className="flex min-w-0 items-center gap-2 rounded-md border bg-card px-2 py-1 text-sm">
                                <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate">{describePath(pattern)}</span>
                                <code className="max-w-[40%] shrink-0 truncate rounded bg-muted px-1 font-mono text-xs text-muted-foreground" title={pattern}>{pattern}</code>
                                <button
                                    type="button"
                                    disabled={disabled}
                                    aria-label={`Remove ${pattern}`}
                                    className="rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
                                    onClick={() => onChange(value.filter((entry) => entry !== pattern))}
                                >
                                    <XIcon className="size-3.5" aria-hidden="true" />
                                </button>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="text-xs text-muted-foreground">No rules.</p>
            )}

            <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto]">
                <SelectField small value={kind} disabled={disabled} options={PATH_KINDS.map((entry) => ({ value: entry.value, label: entry.label }))} onChange={(next) => next && setKind(next)} />
                <Input
                    id={id}
                    value={text}
                    disabled={disabled}
                    placeholder={meta.placeholder}
                    spellCheck={false}
                    aria-invalid={Boolean(problem)}
                    className="h-7 font-mono text-[13px]"
                    onChange={(event) => { setText(event.target.value); setProblem(null); }}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }}
                />
                <Button type="button" size="sm" variant="outline" disabled={disabled || !text.trim()} onClick={add}><PlusIcon />Add</Button>
            </div>
            <p className="text-xs text-muted-foreground">{meta.hint}{text.trim() ? <> Rule: <code className="rounded bg-muted px-1 font-mono">{composePath(kind, text) || '…'}</code></> : null}</p>
            {problem ? <p className="text-xs text-destructive" role="alert">{problem}</p> : null}

            {presets.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">Quick add:</span>
                    {presets.map((preset) => {
                        const all = preset.patterns.every((pattern) => value.some((entry) => entry.toLowerCase() === pattern.toLowerCase()));
                        return (
                            <Badge key={preset.label} asChild variant={all ? 'secondary' : 'outline'} className="cursor-pointer font-normal">
                                <button type="button" disabled={disabled || all} title={preset.patterns.join(', ')} onClick={() => addAll(preset.patterns)}>{all ? '✓ ' : '+ '}{preset.label}</button>
                            </Badge>
                        );
                    })}
                </div>
            ) : null}
        </Field>
    );
}
