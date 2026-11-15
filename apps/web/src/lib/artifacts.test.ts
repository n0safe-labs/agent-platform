import { describe, expect, it } from 'vitest';
import { artifactFilename, artifactKind, artifactMime, artifactsFromMessage, artifactsFromMessages } from './artifacts';

const reply = ['## Deploy script', '```bash', 'echo hi', '```', '', 'Notes', '```html', '<b>ok</b>', '```'].join('\n');

describe('artifacts in assistant replies', () => {
    it('finds code and documents, titled by the heading above them', () => {
        const found = artifactsFromMessage('m1', reply);
        expect(found.map((artifact) => artifact.title)).toEqual(['Deploy script', 'html snippet 2']);
        expect(found.map((artifact) => artifact.kind)).toEqual(['code', 'html']);
        expect(found[0]).toMatchObject({ id: 'm1:0', messageId: 'm1', lang: 'bash', text: 'echo hi' });
    });

    it('only reads the assistant’s messages', () => {
        expect(artifactsFromMessages([{ id: 'u', role: 'user', content: '```ts\nx\n```' }, { id: 'a', role: 'assistant', content: reply }])).toHaveLength(2);
    });

    it('names files safely and picks preview kinds', () => {
        const [code, html] = artifactsFromMessage('m1', reply);
        expect(artifactFilename(code!)).toBe('Deploy-script.sh');
        expect(artifactFilename({ ...code!, title: 'my file', lang: 'typescript' })).toBe('my-file.ts');
        expect(artifactKind('MD')).toBe('markdown');
        expect(artifactKind('ts')).toBe('code');
        expect(artifactMime(html!)).toMatch(/html/);
        expect(artifactMime(code!)).toMatch(/text\/plain/);
    });
});
