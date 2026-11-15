import { describe, expect, it } from 'vitest';
import { evaluateSkillChecks, evaluateSkillSuite, evaluateSkillTest } from './skills.evaluation';
import { generateSkillMarkdown, parseSkillMarkdown } from './skills.markdown';
import { normaliseBindingInput, normaliseSkillInput, validateBinding, validateSkill } from './skills.validation';
import type { SkillInput, SkillTestCase } from './skills.types';

const stored = (over: Partial<SkillInput> = {}) =>
    normaliseSkillInput({
        name: 'Reviewer',
        description: 'Reviews changes.',
        instructions: 'Read the diff.',
        tags: ['code'],
        surfaces: ['chat', 'job'],
        ...over,
    });

describe('validation', () => {
    it('accepts a sound skill', () => {
        expect(validateSkill('reviewer', stored({ dependencies: [{ type: 'skill', key: 'security' }, { type: 'tool', name: 'repo' }], testCases: [{ name: 'finds risk', task: 'Review', expected: { contains: ['risk'] } }] }))).toEqual([]);
    });

    it('names every structural problem', () => {
        const errors = validateSkill('reviewer', stored({
            name: '',
            surfaces: [],
            dependencies: [{ type: 'skill', key: 'reviewer' }, { type: 'skill', key: 'reviewer' }, { type: 'skill', key: 'bad key' }, { type: 'tool', name: 'x' }, { type: 'tool', name: 'x' }],
            testCases: [{ name: 't', task: ' ', expected: {} }, { name: 't', task: 'Task', expected: { patterns: ['('] } }],
        }));
        expect(errors).toEqual(expect.arrayContaining([
            'The skill needs a name of at most 100 characters.',
            'A skill needs at least one surface: chat, job or workflow.',
            'A skill cannot depend on itself.',
            'The dependency “skill:reviewer” is declared twice.',
            '“bad key” is not a valid skill dependency key.',
            'The dependency “tool:x” is declared twice.',
            'The test case “t” is declared twice.',
            'The test case “t” needs a sample task.',
            'The test case “t” needs at least one expected check.',
            'The test case “t” has an invalid pattern “(”.',
        ]));
    });

    it('validates binding inputs', () => {
        expect(validateBinding('reviewer', normaliseBindingInput({ version: 2, enabled: false }))).toEqual([]);
        expect(normaliseBindingInput({ version: 0, priority: 1.9 })).toEqual({ version: 0, enabled: true, priority: 1 });
        expect(validateBinding('reviewer', normaliseBindingInput({ version: 0 }))).toContain('The pinned version must be a positive integer or null.');
        expect(validateBinding('bad key', normaliseBindingInput({}))).toContain('“bad key” is not a valid skill key.');
    });
});

describe('SKILL.md', () => {
    it('parses front matter, dependencies and allowed tools', () => {
        const parsed = parseSkillMarkdown(['---', 'name: Security review', 'description: Finds risks.', 'enabled: false', 'tags: [security, "release notes"]', 'surfaces: [job]', 'allowed-tools: repo, search', 'dependencies:', '  - skill:base@3', '  - capability:review', 'unknown: ignored', '---', '', 'Look for risks.'].join('\n'));
        expect(parsed.errors).toEqual([]);
        expect(parsed.skill).toMatchObject({
            name: 'Security review',
            description: 'Finds risks.',
            enabled: false,
            tags: ['security', 'release notes'],
            surfaces: ['job'],
            instructions: 'Look for risks.',
            dependencies: [{ type: 'skill', key: 'base', version: 3 }, { type: 'capability', name: 'review' }, { type: 'tool', name: 'repo' }, { type: 'tool', name: 'search' }],
        });
    });

    it('explains malformed markdown', () => {
        expect(parseSkillMarkdown('body only').errors).toEqual(['SKILL.md must start with a “---” front matter block.']);
        expect(parseSkillMarkdown(['---', 'name: X', 'description: D'].join('\n')).errors).toContain('The SKILL.md front matter is not closed with “---”.');
        expect(parseSkillMarkdown(['---', 'name: X', 'description: D', 'surfaces: [email]', 'dependencies:', '  - http:thing', 'enabled: maybe', '---', '', ''].join('\n')).errors).toEqual([
            'The SKILL.md needs instructions after the front matter.',
            '“enabled” must be true or false.',
            'Unknown surface “email”; use chat, job or workflow.',
            'Unknown dependency “http:thing”; use skill:<key>, tool:<name> or capability:<name>.',
        ]);
    });

    it('round-trips generated markdown', () => {
        const skill = stored({ dependencies: [{ type: 'skill', key: 'base', version: 2 }, { type: 'capability', name: 'review' }, { type: 'tool', name: 'repo' }] });
        const markdown = generateSkillMarkdown(skill);
        const parsed = parseSkillMarkdown(markdown);
        expect(parsed.errors).toEqual([]);
        expect(parsed.skill).toMatchObject({ name: skill.name, description: skill.description, instructions: skill.instructions, tags: skill.tags, surfaces: skill.surfaces, dependencies: skill.dependencies });
        expect(generateSkillMarkdown(stored(parsed.skill!))).toBe(markdown);
    });
});

describe('test-case evaluation', () => {
    const test: SkillTestCase = { name: 'risk', task: 'Review a diff', expected: { contains: ['risk', 'impact'], notContains: ['approved'], patterns: ['line \\d+'] } };

    it('passes only when every check holds', () => {
        expect(evaluateSkillTest(test, 'Risk and impact on line 4.')).toEqual({ name: 'risk', passed: true, failures: [] });
        expect(evaluateSkillTest(test, 'Risk approved on line 4.').failures).toEqual(['Expected the answer to contain “impact”.', 'Did not expect “approved” in the answer.']);
        expect(evaluateSkillTest(test, 'Impact only').failures).toEqual(['Expected the answer to contain “risk”.', 'Expected the answer to match /line \\d+/i.']);
    });

    it('fails a suite when an answer is missing', () => {
        const result = evaluateSkillSuite([{ ...test, expected: { contains: ['x'] } }, { name: 'other', task: 't', expected: { patterns: ['('] } }], { risk: 'x' });
        expect(result.passed).toBe(false);
        expect(result.results.map((entry) => entry.passed)).toEqual([true, false]);
    });

    it('returns one result per declared check', () => {
        const result = evaluateSkillChecks(test.expected, 'Risk approved on line 4.');
        expect(result.passed).toBe(false);
        expect(result.checks.map((check) => [check.kind, check.value, check.passed])).toEqual([
            ['contains', 'risk', true],
            ['contains', 'impact', false],
            ['notContains', 'approved', false],
            ['pattern', 'line \\d+', true],
        ]);
    });

    it('reports an invalid pattern without throwing', () => {
        expect(evaluateSkillChecks({ patterns: ['('] }, 'anything').checks).toEqual([
            { kind: 'pattern', value: '(', passed: false, message: 'The expected pattern “(” is not valid.' },
        ]);
    });
});
