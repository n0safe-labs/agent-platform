import { KEY_PATTERN, templateError } from './playbook-template';

export interface PlaybookDraft {
    name: string;
    mode: string;
    instruction: string;
    variables: Array<{ key: string; label: string; type: string; options: string[] }>;
    targetVariable: string | null;
    environmentVariable: string | null;
}

/** The first reason a playbook cannot be saved, in words; null when it can. */
export function playbookError(draft: PlaybookDraft): string | null {
    const keys = new Set<string>();
    for (const variable of draft.variables) {
        if (!KEY_PATTERN.test(variable.key)) return `“${variable.key}” is not a valid variable key.`;
        if (keys.has(variable.key)) return `The variable “${variable.key}” is declared twice.`;
        keys.add(variable.key);
        if (variable.type === 'select' && !variable.options.length) return `“${variable.label || variable.key}” is a choice: give it at least one option.`;
    }
    const target = draft.variables.find((variable) => variable.key === draft.targetVariable);
    if (draft.targetVariable && (!target || (target.type !== 'repository' && target.type !== 'pull_request'))) return 'The target variable must be a declared repository or pull request variable.';
    const environment = draft.variables.find((variable) => variable.key === draft.environmentVariable);
    if (draft.environmentVariable && (!environment || environment.type !== 'environment')) return 'The environment variable must be a declared environment variable.';
    return templateError(draft.instruction, draft.variables);
}

export function slugify(name: string): string {
    const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
    return slug.length >= 2 ? slug : 'playbook';
}

/** `base`, or `base-2`, `base-3`… the first one not in `taken`. */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
        const candidate = `${base.slice(0, 55)}-${n}`;
        if (!taken.has(candidate)) return candidate;
    }
}
