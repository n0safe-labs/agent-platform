import { describe, expect, it } from 'vitest';
import { parseCitations } from './memory-citations';

const event = (type: string, payload: Record<string, unknown> | null) => ({ type, payload });

describe('parseCitations', () => {
    it('reads the memories and knowledge pages a run was offered', () => {
        const citations = parseCitations([
            event('agent.message', { body: 'hello' }),
            event('agent.memory_context', { memories: [{ id: 'm1', title: 'Deploy steps', kind: 'howto', scope: 'github:acme/app', pinned: true }] }),
            event('agent.knowledge_context', { pages: [{ uri: 'kb://runbook', title: 'Release runbook', url: 'https://example.test/runbook', sourceName: 'Docs' }] }),
        ]);
        expect(citations.memories).toEqual([{ id: 'm1', title: 'Deploy steps', kind: 'howto', scope: 'github:acme/app', pinned: true }]);
        expect(citations.pages).toEqual([{ uri: 'kb://runbook', title: 'Release runbook', url: 'https://example.test/runbook', sourceName: 'Docs' }]);
    });

    it('deduplicates across retried runs and ignores malformed entries', () => {
        const citations = parseCitations([
            event('agent.memory_context', { memories: [{ id: 'm1', title: 'One' }, { id: 'm1', title: 'One again' }, { id: 'm2' }, null, 'x'] }),
            event('agent.memory_context', { memories: [{ id: 'm1', title: 'One' }] }),
            event('agent.knowledge_context', { pages: [{ uri: 'kb://a', title: 'A' }, { uri: 'kb://a', title: 'A' }, { title: 'no uri' }] }),
        ]);
        expect(citations.memories.map((memory) => memory.id)).toEqual(['m1']);
        expect(citations.memories[0]!.title).toBe('One');
        expect(citations.memories[0]!.kind).toBe('fact');
        expect(citations.pages.map((page) => page.uri)).toEqual(['kb://a']);
        expect(citations.pages[0]!.url).toBeNull();
    });

    it('ignores non-http links and respects the bound', () => {
        const many = Array.from({ length: 20 }, (_, index) => ({ id: `m${index}`, title: `Memory ${index}` }));
        const citations = parseCitations([event('agent.memory_context', { memories: many }), event('agent.knowledge_context', { pages: [{ uri: 'kb://x', title: 'X', url: 'javascript:alert(1)' }] })], 5);
        expect(citations.memories).toHaveLength(5);
        expect(citations.pages[0]!.url).toBeNull();
    });

    it('returns nothing for a job with no citations or no payload', () => {
        expect(parseCitations([])).toEqual({ memories: [], pages: [] });
        expect(parseCitations([event('agent.memory_context', null), event('agent.knowledge_context', { pages: 'nope' })])).toEqual({ memories: [], pages: [] });
    });
});
