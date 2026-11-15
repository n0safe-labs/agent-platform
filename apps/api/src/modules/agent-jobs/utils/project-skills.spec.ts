import { describe, expect, it } from 'vitest';
import { renderProjectSkills } from './project-skills';
import type { ResolvedSkill } from '@/modules/skills/skills.types';

const skill = (over: Partial<ResolvedSkill>): ResolvedSkill => ({
    key: 'release',
    scope: 'github:acme/shop',
    version: 3,
    name: 'Release',
    description: 'How we ship.',
    instructions: 'Run the release checklist.',
    tags: [],
    surfaces: ['job'],
    dependencies: [],
    ...over,
});

describe('renderProjectSkills', () => {
    it('renders each skill with its key, version and instructions', () => {
        const text = renderProjectSkills([skill({})]);
        expect(text).toMatch(/# Project skills/);
        expect(text).toMatch(/## Release \(release@3\)/);
        expect(text).toMatch(/Run the release checklist/);
    });
    it('skips skills without instructions and caps the block', () => {
        expect(renderProjectSkills([skill({ instructions: '   ' })])).toBe('');
        expect(renderProjectSkills([skill({ instructions: 'x'.repeat(30_000) })], 1000)).toMatch(/skills cut at 1000 characters/);
    });
});
