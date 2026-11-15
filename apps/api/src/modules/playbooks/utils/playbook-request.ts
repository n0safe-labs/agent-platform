import type { PlaybookVariableDef } from '@/config/drizzle/schema';
import { cleanValue } from './playbook-template';

export interface PlaybookLike {
    mode: string;
    scope: string;
    variables: PlaybookVariableDef[];
    targetVariable: string | null;
    environmentVariable: string | null;
}

export interface PlaybookReviewRequest {
    platform?: string;
    scope?: string;
    repository?: string;
    target: { type: 'repository'; paths: string[] } | { type: 'pull_request'; number: number } | { type: 'url'; url: string } | { type: 'task' };
    mode: 'review' | 'test' | 'investigate';
    instruction: string;
    environment?: string;
}

/** `owner/name#12`, `platform:owner/name#12`. */
const PR_REF = /^(.+?)#(\d+)$/;
const REPOSITORY = /^(?:[A-Za-z0-9_-]+:)?[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/;

const isUrl = (value: string): boolean => {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
        return false;
    }
};

/** Values as they will be used: cleaned and keyed by the playbook's own variables, with the variable defaults filled in. */
export function effectiveValues(variables: readonly PlaybookVariableDef[], given: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const variable of variables) {
        const value = cleanValue(given[variable.key] ?? '', variable.type) || cleanValue(variable.default ?? '', variable.type);
        if (value) out[variable.key] = value;
    }
    return out;
}

/** The first problem with the given values (a wrong kind, a value outside the options), in words; null when they are fine. */
export function valueProblems(variables: readonly PlaybookVariableDef[], values: Record<string, string>): string | null {
    for (const variable of variables) {
        const value = values[variable.key];
        if (!value) continue;
        if (variable.type === 'number' && !/^-?\d+(\.\d+)?$/.test(value)) return `“${variable.label}” must be a number.`;
        if (variable.type === 'select' && variable.options.length && !variable.options.includes(value)) return `“${variable.label}” must be one of: ${variable.options.join(', ')}.`;
        if (variable.type === 'repository' && !REPOSITORY.test(value)) return `“${variable.label}” must be a repository written owner/name.`;
        if (variable.type === 'pull_request' && !isUrl(value) && !PR_REF.test(value)) return `“${variable.label}” must be owner/name#123 or a link.`;
    }
    return null;
}

/**
 * The review request a run makes. The target comes from the target variable (a repository, a pull request or a link; none means a
 * plain task). Where to work comes from: the target variable's repository, else the repository inside an `owner/name#n` value, else
 * the first repository variable, else the playbook's own `<platform>:<project>` scope.
 */
export function buildPlaybookRequest(playbook: PlaybookLike, values: Record<string, string>, instruction: string): { request: PlaybookReviewRequest } | { error: string } {
    const mode = playbook.mode === 'test' || playbook.mode === 'investigate' ? playbook.mode : 'review';
    const targetDef = playbook.variables.find((variable) => variable.key === playbook.targetVariable);
    const targetValue = targetDef ? values[targetDef.key] ?? '' : '';

    let repository: string | undefined;
    let target: PlaybookReviewRequest['target'] = { type: 'task' };

    if (targetDef && targetValue) {
        if (targetDef.type === 'repository') {
            repository = targetValue;
            target = { type: 'repository', paths: [] };
        } else if (targetDef.type === 'pull_request') {
            const match = PR_REF.exec(targetValue);
            if (isUrl(targetValue)) target = { type: 'url', url: targetValue };
            else if (match) {
                repository = match[1];
                target = { type: 'pull_request', number: Number(match[2]) };
            } else return { error: `“${targetDef.label}” must be owner/name#123 or a link.` };
        } else if (isUrl(targetValue)) target = { type: 'url', url: targetValue };
    }

    if (!repository && target.type !== 'url') {
        const own = playbook.variables.find((variable) => variable.type === 'repository' && values[variable.key]);
        if (own) repository = values[own.key];
    }

    const request: PlaybookReviewRequest = { target, mode, instruction };
    if (repository) request.repository = repository;
    else if (target.type !== 'url') {
        const at = playbook.scope.indexOf(':');
        if (playbook.scope === 'global' || at <= 0) return { error: 'Choose a repository: this playbook needs one to work in.' };
        request.platform = playbook.scope.slice(0, at);
        request.scope = playbook.scope.slice(at + 1);
    }

    const environment = playbook.environmentVariable ? values[playbook.environmentVariable] : undefined;
    if (environment) request.environment = environment.slice(0, 40);
    return { request };
}
