import { describe, expect, it } from 'vitest';
import {
    assignVariant,
    assignmentBucket,
    capabilityMatrix,
    diffJson,
    formatEdges,
    hasErrors,
    keyFromName,
    missingCapabilities,
    normalizeIssues,
    parseEdges,
    parseJsonObject,
    parseVariants,
    percentageTotal,
    prettyJson,
    promptKeys,
    renderPrompt,
    scopeChoices,
    scopeLabel,
    scopeOfPlace,
    skillMarkdown,
    summarizeDiff,
    topologicalLevels,
    versionsNewestFirst,
} from './studio';

describe('scopes', () => {
    const places = [
        { platform: 'github', platformName: 'GitHub', id: 'acme/app', label: 'acme/app', kind: 'repository' as const },
        { platform: 'jira', platformName: 'Jira', id: 'PROJ', label: 'Project PROJ', kind: 'project' as const },
    ];

    it('addresses a document the way playbooks do', () => {
        expect(scopeOfPlace(places[0]!)).toBe('github:acme/app');
        expect(scopeChoices(places).map((choice) => choice.value)).toEqual(['github:acme/app', 'jira:PROJ']);
    });

    it('labels the global scope and unknown ones', () => {
        expect(scopeLabel('global', scopeChoices(places))).toBe('Organisation');
        expect(scopeLabel('github:acme/app', scopeChoices(places))).toBe('GitHub · acme/app');
        expect(scopeLabel('gitlab:gone/repo', scopeChoices(places))).toBe('gitlab:gone/repo');
    });
});

describe('document keys', () => {
    it('makes keys from names and avoids collisions', () => {
        expect(keyFromName('Security review v2')).toBe('security-review-v2');
        expect(keyFromName('Security review v2', ['security-review-v2'])).toBe('security-review-v2-2');
        expect(keyFromName('  ***  ')).toBe('document');
        expect(keyFromName('3 strikes')).toBe('3-strikes');
    });
});

describe('json documents', () => {
    it('accepts objects only', () => {
        expect(parseJsonObject('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
        expect(parseJsonObject('[1]')).toMatchObject({ ok: false });
        expect(parseJsonObject('')).toMatchObject({ ok: false, error: 'The document is empty.' });
        expect(parseJsonObject('{oops}').ok).toBe(false);
    });

    it('pretty prints in a stable way', () => {
        expect(prettyJson({ b: 1, a: [2] })).toBe('{\n  "b": 1,\n  "a": [\n    2\n  ]\n}');
    });
});

describe('version diff', () => {
    it('reports added, removed and changed paths', () => {
        const changes = diffJson({ a: 1, b: { c: 'x' }, list: ['one', 'two'] }, { a: 2, b: { c: 'x' }, list: ['one', 'three'], d: true });
        expect(changes).toEqual([
            { path: 'a', kind: 'changed', before: 1, after: 2 },
            { path: 'd', kind: 'added', before: undefined, after: true },
            { path: 'list[1]', kind: 'changed', before: 'two', after: 'three' },
        ]);
        expect(summarizeDiff(changes)).toEqual({ added: 1, removed: 0, changed: 2 });
    });

    it('tracks removed keys and array length', () => {
        const changes = diffJson({ a: 1, list: [1, 2] }, { list: [1] });
        expect(changes).toEqual([
            { path: 'a', kind: 'removed', before: 1, after: undefined },
            { path: 'list[1]', kind: 'removed', before: 2, after: undefined },
        ]);
    });

    it('stops at the limit', () => {
        expect(diffJson({ a: 1, b: 2, c: 3 }, { a: 9, b: 9, c: 9 }, 2)).toHaveLength(2);
    });

    it('orders versions newest first', () => {
        expect(versionsNewestFirst([{ version: 1 }, { version: 3 }, { version: 2 }]).map((entry) => entry.version)).toEqual([3, 2, 1]);
    });
});

describe('lint feedback', () => {
    it('reads the shapes a lint may return', () => {
        expect(normalizeIssues(['name is required'])).toEqual([{ level: 'error', message: 'name is required' }]);
        expect(normalizeIssues({ ok: false, errors: ['bad'], warnings: ['meh'] })).toEqual([
            { level: 'error', message: 'bad' },
            { level: 'warning', message: 'meh' },
        ]);
        expect(normalizeIssues({ issues: [{ severity: 'warn', message: 'slow', path: 'budgets' }] })).toEqual([
            { level: 'warning', message: 'slow', path: 'budgets' },
        ]);
        expect(normalizeIssues({ ok: false, issues: [{ severity: 'error', message: 'bad' }], errors: [{ severity: 'error', message: 'bad' }] })).toEqual([{ level: 'error', message: 'bad' }]);
        expect(normalizeIssues({ ok: true })).toEqual([]);
        expect(normalizeIssues(undefined)).toEqual([]);
    });

    it('flags errors, not warnings', () => {
        expect(hasErrors([{ level: 'warning', message: 'meh' }])).toBe(false);
        expect(hasErrors([{ level: 'error', message: 'bad' }])).toBe(true);
    });
});

describe('skill files', () => {
    it('renders front matter and body', () => {
        expect(skillMarkdown({ name: 'Release notes', description: 'Writes them', dependencies: ['git', { name: 'jira' }], enabled: true, body: 'Do it.' })).toBe(
            '---\nname: Release notes\ndescription: Writes them\ndependencies:\n  - git\n  - jira\n---\n\nDo it.\n',
        );
    });

    it('quotes values YAML would otherwise misread and trims the body', () => {
        const file = skillMarkdown({ name: 'A: B', description: '', enabled: false, body: '\n\nBody\n\n' });
        expect(file).toContain('name: "A: B"');
        expect(file).not.toContain('enabled:');
        expect(file.endsWith('Body\n')).toBe(true);
    });
});

describe('prompts', () => {
    it('finds and substitutes variables, keeping unknown ones visible', () => {
        expect(promptKeys('Hi {{name}}, {{ team }} and {{name}}')).toEqual(['name', 'team']);
        expect(renderPrompt('Hi {{name}}, {{missing}}', { name: 'Ada' })).toBe('Hi Ada, {{missing}}');
        expect(renderPrompt('{{name | default:there}}', {})).toBe('there');
    });
});

describe('workflows', () => {
    it('round-trips edges', () => {
        const edges = parseEdges('a -> b\nb → c\nnot an edge\n=> d');
        expect(edges).toEqual([{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]);
        expect(formatEdges(edges)).toBe('a -> b\nb -> c');
    });

    it('groups a DAG into topological levels', () => {
        const levels = topologicalLevels(['lint', 'test', 'build', 'deploy'], [
            { from: 'lint', to: 'test' },
            { from: 'lint', to: 'build' },
            { from: 'test', to: 'deploy' },
            { from: 'build', to: 'deploy' },
        ]);
        expect(levels).toEqual([['lint'], ['build', 'test'], ['deploy']]);
        expect(topologicalLevels(['a', 'b'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }])).toBeNull();
    });

    it('includes edges to nodes that were not declared', () => {
        expect(topologicalLevels(['a'], [{ from: 'a', to: 'b' }])).toEqual([['a'], ['b']]);
    });
});

describe('experiments', () => {
    const variants = parseVariants('control = 50\nvariant = 30\nbold = 20');

    it('parses percentages', () => {
        expect(variants).toEqual([{ name: 'control', percent: 50 }, { name: 'variant', percent: 30 }, { name: 'bold', percent: 20 }]);
        expect(percentageTotal(variants)).toBe(100);
    });

    it('assigns deterministically and only when percentages add up', () => {
        const first = assignVariant('job-42', variants);
        expect(first).not.toBeNull();
        expect(assignVariant('job-42', variants)).toEqual(first);
        expect(assignVariant('', variants)).toBeNull();
        expect(assignVariant('job-42', [{ name: 'a', percent: 40 }])).toBeNull();
    });

    it('keeps buckets inside the range', () => {
        for (const subject of ['a', 'b', 'job-1', 'very long subject ✨']) {
            expect(assignmentBucket(subject)).toBeGreaterThanOrEqual(0);
            expect(assignmentBucket(subject)).toBeLessThan(100);
        }
    });
});

describe('capability matrix', () => {
    it('reports what the runtime lacks and why', () => {
        const checks = capabilityMatrix(['shell', 'browser', 'mcp', 'shell'], { shell: true, browser: false, mcp: true, unavailable: { browser: 'not installed' } });
        expect(checks).toEqual([
            { capability: 'shell', available: true, reason: '' },
            { capability: 'browser', available: false, reason: 'not installed' },
            { capability: 'mcp', available: true, reason: '' },
        ]);
        expect(missingCapabilities(checks).map((check) => check.capability)).toEqual(['browser']);
        expect(capabilityMatrix(['shell'], null)).toEqual([{ capability: 'shell', available: false, reason: '' }]);
    });
});
