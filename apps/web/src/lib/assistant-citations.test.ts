import { describe, expect, it } from 'vitest';
import { citationsSummary, collectCitations, groupCitations } from './assistant-citations';

const job = (id: string, extra: Record<string, unknown> = {}) => ({ tool: { name: 'get_job', args: {}, card: { type: 'job', job: { id, title: `Job ${id}`, state: 'FAILED', href: `/jobs/${id}`, ...extra } } } });

describe('collectCitations', () => {
    it('takes jobs from job cards, job lists and proposals', () => {
        const citations = collectCitations([
            job('a'),
            { tool: { card: { type: 'jobs', items: [{ id: 'b', title: 'Review', state: 'SUCCEEDED' }, { id: 'c' }] } } },
            { tool: { card: { type: 'proposal', jobId: 'd', title: 'Test staging' } } },
        ]);
        expect(citations.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(['job:a', 'job:b', 'job:c', 'job:d']);
        expect(citations.find((entry) => entry.id === 'b')).toMatchObject({ title: 'Review', href: '/jobs/b', detail: 'SUCCEEDED' });
        expect(citations.find((entry) => entry.id === 'd')).toMatchObject({ title: 'Test staging', href: '/jobs/d' });
    });

    it('takes knowledge hits with their link and source', () => {
        const citations = collectCitations([
            { tool: { card: { type: 'knowledge', query: 'deploy', hits: [{ title: 'Deploy guide', source: 'handbook', url: 'https://docs/guide', snippet: 'run make deploy' }] } } },
        ]);
        expect(citations).toEqual([{ kind: 'knowledge', id: 'https://docs/guide', title: 'Deploy guide', href: 'https://docs/guide', detail: 'handbook' }]);
    });

    it('takes memories from saved cards and remember calls', () => {
        const citations = collectCitations([
            { tool: { card: { type: 'saved', what: 'memory', title: 'Squash merges', detail: 'Every pull request is squashed.' } } },
            { toolName: 'remember', tool: { name: 'remember', args: { title: 'Staging window', body: 'No deploys on Friday.' }, card: null } },
        ]);
        expect(citations.map((entry) => entry.title)).toEqual(['Squash merges', 'Staging window']);
        expect(citations.every((entry) => entry.kind === 'memory')).toBe(true);
    });
});

describe('dedupe and grouping', () => {
    it('keeps the first sighting of a source used twice', () => {
        const citations = collectCitations([job('a'), job('a', { title: 'Changed' })]);
        expect(citations).toHaveLength(1);
        expect(citations[0]?.title).toBe('Job a');
    });

    it('groups by kind in a fixed order and says how many there are', () => {
        const citations = collectCitations([
            { tool: { card: { type: 'knowledge', query: 'x', hits: [{ title: 'Doc', source: 'wiki', url: null, snippet: 'x' }] } } },
            job('a'),
            { tool: { card: { type: 'saved', what: 'memory', title: 'Note', detail: 'n' } } },
        ]);
        expect(groupCitations(citations).map((group) => group.label)).toEqual(['Jobs', 'Knowledge', 'Memories']);
        expect(citationsSummary(citations)).toBe('3 sources');
        expect(citationsSummary(citations.slice(0, 1))).toBe('1 source');
        expect(citationsSummary([])).toBe('');
    });
});
