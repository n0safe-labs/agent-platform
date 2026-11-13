import { describe, expect, it } from 'vitest';
import { allowedDurations, deciderLabel, durationLabel, grantScopeLabel, headline, subject } from './capabilities';

describe('headline', () => {
    it('lists the hosts to read', () => {
        expect(headline('web_host', { hosts: ['pypi.org', 'files.pythonhosted.org'] })).toBe('Wants to read pypi.org, files.pythonhosted.org');
        expect(headline('web_host', {})).toBe('Wants to read unspecified hosts');
    });
    it('words a budget request with singular and plural', () => {
        expect(headline('budget', { steps: 40, minutes: 20 })).toBe('Wants 40 more steps and 20 more minutes');
        expect(headline('budget', { steps: 1 })).toBe('Wants 1 more step');
        expect(headline('budget', {})).toBe('Wants a larger budget');
    });
    it('names the credential, the server and the action', () => {
        expect(headline('secret', { name: 'NPM_TOKEN' })).toBe('Wants the credential NPM_TOKEN');
        expect(headline('tool', { server: 'github' })).toBe('Wants to use the MCP server github');
        expect(headline('approval', { action: 'delete the branch' })).toBe('Asks permission to delete the branch');
        expect(headline('action', { tool: 'ticket_create', target: 'github:acme/app' })).toBe('Asks to use ticket_create on github:acme/app');
        expect(subject('action', { tool: 'knowledge_write' })).toBe('knowledge_write');
    });
    it('describes a bigger worker', () => {
        expect(headline('resources', { memoryMb: 4096, cpus: 2 })).toBe('Wants a bigger worker: 4096 MB, 2 CPUs');
        expect(subject('resources', { cpus: 1 })).toBe('1 CPU');
    });
});

describe('durations', () => {
    it('only offers "this job" where nothing longer makes sense', () => {
        expect(allowedDurations('approval')).toEqual(['job']);
        expect(allowedDurations('action')).toEqual(['job', 'week', 'project']);
        expect(allowedDurations('budget')).toEqual(['job']);
        expect(allowedDurations('resources')).toEqual(['job']);
        expect(allowedDurations('secret')).toEqual(['job', 'week', 'project']);
    });
    it('labels durations, with a dash when there is none', () => {
        expect(durationLabel('week')).toBe('For a week');
        expect(durationLabel(null)).toBe('—');
    });
});

describe('labels', () => {
    it('shows the rule as automatic', () => {
        expect(deciderLabel('rule')).toBe('automatic rule');
        expect(deciderLabel('alice')).toBe('alice');
        expect(deciderLabel(null)).toBe('—');
    });
    it('says where a grant applies', () => {
        expect(grantScopeLabel(null)).toBe('Whole project');
        expect(grantScopeLabel('j1')).toBe('Job j1');
    });
});
