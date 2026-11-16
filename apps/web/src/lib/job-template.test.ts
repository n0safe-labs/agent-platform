import { describe, expect, it } from 'vitest';
import { canTemplate, templateCreatePayload, templateFromJob, templateIdempotencyKey, type TemplateSource } from './job-template';

const source = (overrides: Partial<TemplateSource> = {}): TemplateSource => ({
    id: 'job-abc',
    state: 'SUCCEEDED',
    issueNumber: 42,
    issueTitle: 'Checkout crashes',
    issueUrl: 'https://example.test/acme/shop/issues/42',
    repositoryFullName: 'acme/shop',
    prompt: 'Fix the crash.',
    agentProvider: 'claude-code',
    role: 'issue_solver',
    targetType: 'issue',
    baseRef: 'main',
    priority: 2,
    ...overrides,
});

describe('job templates', () => {
    it('is only offered for a finished job', () => {
        expect(canTemplate({ state: 'RUNNING' })).toBe(false);
        expect(canTemplate({ state: 'SUCCEEDED' })).toBe(true);
        expect(templateFromJob(source({ state: 'RUNNING' }))).toBeNull();
        expect(templateFromJob(source({ issueNumber: 0 }))).toBeNull();
    });

    it('prefills repository, item, prompt, harness and role', () => {
        expect(templateFromJob(source())).toEqual({
            repositoryFullName: 'acme/shop',
            issueNumber: 42,
            issueTitle: 'Checkout crashes',
            issueUrl: 'https://example.test/acme/shop/issues/42',
            prompt: 'Fix the crash.',
            agentProvider: 'claude-code',
            role: 'issue_solver',
            targetType: 'issue',
            baseRef: 'main',
            priority: 2,
        });
        expect(templateFromJob(source({ role: 'unknown', targetType: 'pull_request' }))).toMatchObject({ role: 'issue_solver', targetType: 'pull_request' });
        expect(templateFromJob(source({ priority: 5000 }))?.priority).toBe(1000);
    });

    it('builds the create payload with empty optionals omitted', () => {
        const template = templateFromJob(source({ issueUrl: null, baseRef: null }))!;
        const payload = templateCreatePayload('job-abc', template);
        expect(payload).toMatchObject({ repositoryFullName: 'acme/shop', issueNumber: 42, role: 'issue_solver', priority: 2 });
        expect(payload).not.toHaveProperty('issueUrl');
        expect(payload).not.toHaveProperty('baseRef');
        expect(payload.idempotencyKey).toBe(templateIdempotencyKey('job-abc', template));
    });

    it('dedupes the same edit and separates different ones', () => {
        const template = templateFromJob(source())!;
        const first = templateIdempotencyKey('job-abc', template);
        expect(templateIdempotencyKey('job-abc', { ...template })).toBe(first);
        expect(templateIdempotencyKey('job-abc', { ...template, prompt: 'Fix it another way.' })).not.toBe(first);
        expect(templateIdempotencyKey('job-other', template)).not.toBe(first);
    });
});
