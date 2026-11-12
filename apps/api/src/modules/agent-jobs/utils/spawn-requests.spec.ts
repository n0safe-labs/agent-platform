import { describe, expect, it } from 'vitest';
import { parseSpawnRequests, stripSpawnBlocks } from './spawn-requests';

const block = (json: string) => `Done.\n\n\`\`\`agent-spawn\n${json}\n\`\`\`\n`;

describe('parseSpawnRequests', () => {
    it('parses a valid block and defaults the repository', () => {
        const { requests, problems } = parseSpawnRequests(
            block('{"requests":[{"title":"Add docs","body":"why"},{"repository":"acme/lib","title":"Fix lib","role":"issue_triage"}]}'),
        );
        expect(problems).toEqual([]);
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ title: 'Add docs', body: 'why' });
        expect(requests[0].repository).toBeUndefined();
        expect(requests[1]).toMatchObject({ repository: 'acme/lib', role: 'issue_triage' });
    });

    it('returns nothing for output without a block', () => {
        expect(parseSpawnRequests('just a summary')).toEqual({ requests: [], problems: [] });
        expect(parseSpawnRequests(null)).toEqual({ requests: [], problems: [] });
    });

    it('reports (not drops) malformed JSON, bad shapes and invalid requests', () => {
        expect(parseSpawnRequests(block('{nope')).problems[0]).toMatch(/not valid JSON/);
        expect(parseSpawnRequests(block('{"requests":"x"}')).problems[0]).toMatch(/invalid shape/);
        const mixed = parseSpawnRequests(block('{"requests":[{"title":"ok title"},{"title":"x"},{"title":"fine","repository":"../etc/passwd"}]}'));
        expect(mixed.requests).toHaveLength(1);
        expect(mixed.problems).toHaveLength(2);
    });

    it('rejects roles outside the known set and oversized blocks', () => {
        expect(parseSpawnRequests(block('{"requests":[{"title":"abc","role":"root"}]}')).requests).toHaveLength(0);
        const many = JSON.stringify({ requests: Array.from({ length: 21 }, () => ({ title: 'abc' })) });
        expect(parseSpawnRequests(block(many)).requests).toHaveLength(0);
    });

    it('strips spawn blocks from public text', () => {
        const text = stripSpawnBlocks(`Summary here.\n${block('{"requests":[]}')}Tail.`);
        expect(text).not.toContain('agent-spawn');
        expect(text).toContain('Summary here.');
    });
});
