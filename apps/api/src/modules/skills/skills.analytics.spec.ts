import { describe, expect, it } from 'vitest';
import { skillKeysOf, summariseSkillUsage, type SkillUsageEvent } from './skills.analytics';

const event = (over: Partial<SkillUsageEvent> = {}): SkillUsageEvent => ({
    jobId: 'job-1',
    createdAt: '2026-05-02T10:00:00.000Z',
    repository: 'acme/shop',
    message: '1 project skill in the prompt: reviewer',
    ...over,
});

describe('skill usage event parsing', () => {
    it('reads the comma-separated list from the prompt message', () => {
        expect(skillKeysOf({ message: '1 project skill in the prompt: reviewer' })).toEqual(['reviewer']);
        expect(skillKeysOf({ message: '2 project skills in the prompt: reviewer, security' })).toEqual(['reviewer', 'security']);
        expect(skillKeysOf({ message: '2 project skills in the prompt: reviewer, reviewer' })).toEqual(['reviewer']);
    });

    it('ignores unrelated messages and prefers a structured payload', () => {
        expect(skillKeysOf({ message: 'agent started' })).toEqual([]);
        expect(skillKeysOf({ message: null })).toEqual([]);
        expect(skillKeysOf({ message: 'ignored', payload: { skills: ['reviewer', '  ', 3] } })).toEqual(['reviewer']);
    });
});

describe('skill usage aggregation', () => {
    it('counts uses, distinct jobs, last use and repositories per skill', () => {
        const usage = summariseSkillUsage([
            event(),
            event({ jobId: 'job-2', createdAt: '2026-05-04T10:00:00.000Z', repository: 'acme/blog', message: '1 project skill in the prompt: reviewer' }),
            event({ jobId: 'job-3', createdAt: '2026-05-03T10:00:00.000Z', repository: null, message: '1 project skill in the prompt: security' }),
        ]);

        expect(usage).toEqual([
            { key: 'reviewer', count: 2, jobs: 2, lastUsed: '2026-05-04T10:00:00.000Z', repositories: ['acme/blog', 'acme/shop'] },
            { key: 'security', count: 1, jobs: 1, lastUsed: '2026-05-03T10:00:00.000Z', repositories: [] },
        ]);
    });

    it('drops malformed timestamps and returns an empty list when nothing matched', () => {
        expect(summariseSkillUsage([event({ createdAt: 'not a date' })])).toEqual([]);
        expect(summariseSkillUsage([event({ message: 'agent started' })])).toEqual([]);
    });
});
