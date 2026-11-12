import { describe, expect, it } from 'vitest';
import { parseContextRequests, parseTicketRef, stripContextBlocks } from './context-requests';

const block = (json: unknown) => `Summary.\n\n\`\`\`agent-context\n${JSON.stringify(json)}\n\`\`\``;

describe('parseContextRequests', () => {
    it('reads valid requests and drops duplicates', () => {
        const { requests, problems } = parseContextRequests(block({ requests: [{ kind: 'ticket', ref: 'jira:PORTAL-12', reason: 'referenced' }, { kind: 'ticket', ref: 'JIRA:portal-12' }, { kind: 'parent' }] }));
        expect(problems).toEqual([]);
        expect(requests.map((request) => request.kind)).toEqual(['ticket', 'parent']);
    });

    it('reports invalid blocks and entries instead of throwing', () => {
        expect(parseContextRequests('```agent-context\nnot json\n```').problems).toHaveLength(1);
        const { requests, problems } = parseContextRequests(block({ requests: [{ kind: 'ticket' }, { kind: 'secrets' }, { kind: 'similar' }] }));
        expect(requests).toEqual([{ kind: 'similar', reason: '' }]);
        expect(problems).toHaveLength(2);
    });

    it('caps the number of requests', () => {
        const many = Array.from({ length: 8 }, (_, index) => ({ kind: 'ticket', ref: `P-${index + 1}` }));
        const { requests, problems } = parseContextRequests(block({ requests: many }));
        expect(requests).toHaveLength(5);
        expect(problems.join(' ')).toMatch(/first 5/);
    });
});

describe('stripContextBlocks', () => {
    it('removes the directive from the text people read', () => {
        expect(stripContextBlocks(block({ requests: [{ kind: 'parent' }] }))).toBe('Summary.');
    });
});

describe('parseTicketRef', () => {
    it('understands Jira keys and repository issues, with or without a platform', () => {
        expect(parseTicketRef('portal-12', 'jira')).toEqual({ platform: 'jira', scope: 'PORTAL', number: 12 });
        expect(parseTicketRef('github:acme/app#7', 'jira')).toEqual({ platform: 'github', scope: 'acme/app', number: 7 });
        expect(parseTicketRef('group/sub/proj#3', 'gitlab')).toEqual({ platform: 'gitlab', scope: 'group/sub/proj', number: 3 });
    });

    it('refuses anything else, including path tricks', () => {
        expect(parseTicketRef('../etc#1', 'github')).toBeNull();
        expect(parseTicketRef('just words', 'jira')).toBeNull();
        expect(parseTicketRef('PORTAL-', 'jira')).toBeNull();
    });
});
