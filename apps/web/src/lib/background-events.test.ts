import { describe, expect, it } from 'vitest';
import { backgroundPrompt, collectBackgroundEvents } from './background-events';

const job = (id: string, state: string, title = id) => ({ id, state, issueTitle: title, sourceRef: `#${id}` });

describe('background events in a conversation', () => {
    it('baselines on first sight and reports only notable transitions after that', () => {
        const first = collectBackgroundEvents(null, [job('a', 'RUNNING'), job('b', 'RUNNING')]);
        expect(first.events).toEqual([]);
        const second = collectBackgroundEvents(first.next, [job('a', 'RUNNING'), job('b', 'SUCCEEDED')]);
        expect(second.events.map((event) => event.jobId)).toEqual(['b']);
        expect(second.events[0]?.title).toBe('b');
        expect(collectBackgroundEvents(second.next, [job('a', 'VALIDATING'), job('b', 'SUCCEEDED')]).events).toEqual([]);
    });

    it('reports a job that appeared already waiting or finished, but words the prompt', () => {
        const first = collectBackgroundEvents(null, []);
        const event = collectBackgroundEvents(first.next, [job('c', 'WAITING_FOR_INPUT')]).events[0]!;
        expect(event.state).toBe('WAITING_FOR_INPUT');
        expect(backgroundPrompt(event)).toContain('need to do');
        expect(backgroundPrompt(event)).toContain('waiting for input');
    });
});
