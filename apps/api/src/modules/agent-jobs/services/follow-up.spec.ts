import { describe, expect, it } from 'vitest';
import { renderRefusal, renderStatus, type StatusInput } from './follow-up';

const base: StatusInput = { state: 'queued', role: 'issue_solver', botName: 'Atlas', jobId: '12345678-aaaa', level: 'status' };

describe('renderStatus', () => {
    it('says nothing when follow-up is off', () => {
        expect(renderStatus({ ...base, level: 'off' })).toBeNull();
    });
    it('queued and running name the role', () => {
        expect(renderStatus(base)).toContain('picked this up');
        expect(renderStatus({ ...base, role: 'code_reviewer' })).toContain('reviewing this pull request');
        expect(renderStatus({ ...base, state: 'running', role: 'issue_triage' })).toContain('triaging this issue');
    });
    it('shows provider and model only in detailed mode', () => {
        const running = { ...base, state: 'running' as const, provider: '9router', model: 'combo-1' };
        expect(renderStatus(running)).not.toContain('9router');
        expect(renderStatus({ ...running, level: 'detailed' })).toContain('9router · combo-1');
    });
    it('succeeded links the pull request and trims the summary by level', () => {
        const done = { ...base, state: 'succeeded' as const, pullRequestUrl: 'https://x/pull/1', summary: 'x'.repeat(5000) };
        const status = renderStatus(done)!;
        expect(status).toContain('https://x/pull/1');
        expect(status.length).toBeLessThan(1700);
        expect(renderStatus({ ...done, level: 'detailed' })!.length).toBeGreaterThan(5000);
    });
    it('failed quotes a short reason', () => {
        const text = renderStatus({ ...base, state: 'failed', failure: 'boom\nsecond line' })!;
        expect(text).toContain('could not finish');
        expect(text).toContain('> boom\n> second line');
    });
    it('always states the job and that nothing is merged automatically', () => {
        expect(renderStatus(base)).toContain('Job `12345678`');
        expect(renderStatus(base)).toContain('never merged automatically');
    });
    it('links the dashboard when it knows where it is', () => {
        expect(renderStatus({ ...base, dashboardUrl: 'http://dash/jobs/1' })).toContain('[details](http://dash/jobs/1)');
    });
});

describe('renderRefusal', () => {
    it('explains why and who can change it', () => {
        const text = renderRefusal({ botName: 'Atlas', reason: 'Blocked by the “wip” label' });
        expect(text).toContain('can\'t take this: Blocked by the “wip” label');
        expect(text).toContain('administrator');
    });
});
