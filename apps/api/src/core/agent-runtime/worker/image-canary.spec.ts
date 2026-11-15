import { describe, expect, it } from 'vitest';
import { canaryBucket } from '@/modules/agent-jobs/orchestration/canary-router';
import { parseCanarySetting, selectCanaryImage, withTag } from './image-canary';

const BASE = 'agent-platform-worker:native';

const jobWithBucket = (atLeast: number, under: number): string => {
    for (let index = 0; index < 10_000; index += 1) {
        const id = `job-${index}`;
        const bucket = canaryBucket(id);
        if (bucket >= atLeast && bucket < under) return id;
    }
    throw new Error('no job id found');
};

describe('the canary setting', () => {
    it('reads tag@percent, and refuses anything else', () => {
        expect(parseCanarySetting('canary@20')).toEqual({ tag: 'canary', percent: 20 });
        expect(parseCanarySetting('  preview-2 @ 100 ')).toEqual({ tag: 'preview-2', percent: 100 });
        expect(parseCanarySetting('')).toBeNull();
        expect(parseCanarySetting(null)).toBeNull();
        expect(parseCanarySetting('canary')).toBeNull();
        expect(parseCanarySetting('canary@0')).toBeNull();
        expect(parseCanarySetting('canary@101')).toBeNull();
        expect(parseCanarySetting('canary@ten')).toBeNull();
        expect(parseCanarySetting('a@10@20')).toBeNull();
        expect(parseCanarySetting('bad/tag@10')).toBeNull();
    });
});

describe('the canary image', () => {
    it('replaces only the tag, keeping a registry port whole', () => {
        expect(withTag(BASE, 'canary')).toBe('agent-platform-worker:canary');
        expect(withTag('registry.example.com:5000/app', 'canary')).toBe('registry.example.com:5000/app:canary');
        expect(withTag('app', 'canary')).toBe('app:canary');
    });

    it('routes by job id: the same job always lands in the same lane', () => {
        const inside = jobWithBucket(0, 10);
        const outside = jobWithBucket(10, 100);
        const first = selectCanaryImage(inside, BASE, 'canary@10');
        expect(first?.image).toBe('agent-platform-worker:canary');
        expect(selectCanaryImage(inside, BASE, 'canary@10')).toEqual(first);
        expect(selectCanaryImage(outside, BASE, 'canary@10')).toBeNull();
    });

    it('100% is everything, and a malformed or absent setting is stable', () => {
        const anyJob = jobWithBucket(0, 100);
        expect(selectCanaryImage(anyJob, BASE, 'canary@100')?.image).toBe('agent-platform-worker:canary');
        expect(selectCanaryImage(anyJob, BASE, 'canary@0')).toBeNull();
        expect(selectCanaryImage(anyJob, BASE, '')).toBeNull();
        expect(selectCanaryImage(anyJob, BASE, 'not-a-setting')).toBeNull();
    });
});
