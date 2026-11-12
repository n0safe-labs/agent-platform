/**
 * Builders for the two kinds of pattern people used to type by hand: names ("acme/*", "PROJ") and file paths
 * ("docs/", "**\/*.md"). A builder offers the shapes people actually mean (everything, starts with, a folder, a file type…)
 * and composes the pattern from them; an existing pattern is read back into the same shapes, or kept as "custom" when it
 * is something the builder cannot express. Pure: the controls are in components/typed.
 */

// ---------------------------------------------------------------- names (projects, repositories, boards, epics)
export type NameMode = 'any' | 'exact' | 'starts' | 'ends' | 'contains' | 'custom';

export const NAME_MODES: ReadonlyArray<{ value: NameMode; label: string; hint: string }> = [
    { value: 'any', label: 'Anything', hint: 'Every one.' },
    { value: 'exact', label: 'Exactly', hint: 'This one only.' },
    { value: 'starts', label: 'Starts with', hint: 'For example acme/ matches acme/api and acme/web.' },
    { value: 'ends', label: 'Ends with', hint: 'For example -api matches admin-api.' },
    { value: 'contains', label: 'Contains', hint: 'Anywhere in the name.' },
];

const bare = (value: string) => value.replace(/\*/g, '').trim();

export function composeName(mode: NameMode, value: string): string {
    const text = bare(value);
    switch (mode) {
        case 'any':
            return '*';
        case 'exact':
            return text;
        case 'starts':
            return text ? `${text}*` : '*';
        case 'ends':
            return text ? `*${text}` : '*';
        case 'contains':
            return text ? `*${text}*` : '*';
        case 'custom':
            return value.trim();
    }
}

export function parseName(pattern: string): { mode: NameMode; value: string } {
    const text = pattern.trim();
    if (!text || text === '*') return { mode: 'any', value: '' };
    const stars = (text.match(/\*/g) ?? []).length;
    if (!stars) return { mode: 'exact', value: text };
    if (stars === 1 && text.endsWith('*')) return { mode: 'starts', value: text.slice(0, -1) };
    if (stars === 1 && text.startsWith('*')) return { mode: 'ends', value: text.slice(1) };
    if (stars === 2 && text.startsWith('*') && text.endsWith('*') && text.length > 2) return { mode: 'contains', value: text.slice(1, -1) };
    return { mode: 'custom', value: text };
}

/** A pattern in words, for a summary: "starts with acme/", "anything". */
export function describeName(pattern: string): string {
    const { mode, value } = parseName(pattern);
    switch (mode) {
        case 'any':
            return 'anything';
        case 'exact':
            return value;
        case 'starts':
            return `starts with ${value}`;
        case 'ends':
            return `ends with ${value}`;
        case 'contains':
            return `contains ${value}`;
        case 'custom':
            return `matches ${value}`;
    }
}

// ---------------------------------------------------------------- file paths
export type PathKind = 'folder' | 'type-anywhere' | 'type-root' | 'name-anywhere' | 'file' | 'custom';

export const PATH_KINDS: ReadonlyArray<{ value: PathKind; label: string; hint: string; placeholder: string }> = [
    { value: 'folder', label: 'A folder and everything in it', hint: 'The folder at the root of the repository.', placeholder: 'src/payments' },
    { value: 'type-anywhere', label: 'A file type, anywhere', hint: 'Every file with this extension, in any folder.', placeholder: 'md' },
    { value: 'type-root', label: 'A file type, in the root only', hint: 'Files with this extension next to the README, not in folders.', placeholder: 'lock' },
    { value: 'name-anywhere', label: 'A file name, anywhere', hint: 'Every file with exactly this name, in any folder.', placeholder: 'package-lock.json' },
    { value: 'file', label: 'One file', hint: 'A single file, by its path.', placeholder: 'docs/CHANGELOG.md' },
    { value: 'custom', label: 'Custom pattern', hint: '* stays inside a folder, ** crosses folders.', placeholder: 'src/**/*.test.ts' },
];

const trimSlashes = (value: string) => value.trim().replace(/^\/+/, '');
const extension = (value: string) => value.trim().replace(/^[*.]+/, '');

export function composePath(kind: PathKind, value: string): string {
    switch (kind) {
        case 'folder': {
            const folder = trimSlashes(value).replace(/\/+$/, '');
            return folder ? `${folder}/` : '';
        }
        case 'type-anywhere': {
            const ext = extension(value);
            return ext ? `**/*.${ext}` : '';
        }
        case 'type-root': {
            const ext = extension(value);
            return ext ? `*.${ext}` : '';
        }
        case 'name-anywhere': {
            const name = trimSlashes(value);
            return name ? `**/${name}` : '';
        }
        case 'file':
            return trimSlashes(value);
        case 'custom':
            return value.trim();
    }
}

export function parsePath(pattern: string): { kind: PathKind; value: string } {
    const text = trimSlashes(pattern);
    if (!text) return { kind: 'custom', value: '' };
    const hasWildcard = /[*?]/.test(text);
    if (!hasWildcard) return text.endsWith('/') ? { kind: 'folder', value: text.replace(/\/+$/, '') } : { kind: 'file', value: text };
    if (text.endsWith('/**') && !/[*?]/.test(text.slice(0, -3))) return { kind: 'folder', value: text.slice(0, -3) };
    const anywhere = /^\*\*\/\*\.([A-Za-z0-9_-]+)$/.exec(text);
    if (anywhere) return { kind: 'type-anywhere', value: anywhere[1] };
    const root = /^\*\.([A-Za-z0-9_-]+)$/.exec(text);
    if (root) return { kind: 'type-root', value: root[1] };
    const named = /^\*\*\/([^*?/]+)$/.exec(text);
    if (named) return { kind: 'name-anywhere', value: named[1] };
    return { kind: 'custom', value: text };
}

/** A path rule in words: "folder src/payments", "every .md file". */
export function describePath(pattern: string): string {
    const { kind, value } = parsePath(pattern);
    switch (kind) {
        case 'folder':
            return `folder ${value}/`;
        case 'type-anywhere':
            return `every .${value} file`;
        case 'type-root':
            return `.${value} files in the root`;
        case 'name-anywhere':
            return `every file named ${value}`;
        case 'file':
            return `file ${value}`;
        case 'custom':
            return `pattern ${value}`;
    }
}

/** Why a path rule is not usable, or null. Patterns are repository-relative and never reach outside it. */
export function pathProblem(pattern: string): string | null {
    const text = pattern.trim();
    if (!text) return 'Enter a path';
    if (text.length > 300) return 'Too long (300 characters at most)';
    if (/(^|\/)\.\.(\/|$)/.test(text)) return 'A path cannot contain ..';
    if (/\s/.test(text.replace(/ /g, ''))) return 'No line breaks or tabs';
    return null;
}
