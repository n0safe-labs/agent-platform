import { describe, expect, it } from 'vitest';
import { NEEDS_HELP_EVENT, hasNeedsHelp, needsHelpOf } from './runtime-escalation';

const card = (payload: unknown) => ({ type: 'agent.present', payload: { card: { key: 'needs-help', title: 'The agent needs help', body: `x\n\n\`\`\`agent-needs-help\n${JSON.stringify(payload)}\n\`\`\`` } } });

describe('needsHelpOf', () => {
    it('reads the escalation from the card the loop always shows', () => {
        expect(needsHelpOf([card({ question: 'Which environment?', context: 'Staging is down.', assume: 'Test locally.', step: 4 })])).toEqual({
            question: 'Which environment?',
            context: 'Staging is down.',
            assume: 'Test locally.',
            step: 4,
        });
        expect(hasNeedsHelp([card({ question: 'Which branch?' })])).toBe(true);
    });

    it('accepts a host that forwards the dedicated agent.needs_help event', () => {
        expect(needsHelpOf([{ type: NEEDS_HELP_EVENT, payload: { question: 'Proceed?', assume: 'Wait.' } }])).toEqual({ question: 'Proceed?', assume: 'Wait.' });
    });

    it('prefers the newest escalation and ignores unrelated or broken ones', () => {
        const events = [card({ question: 'First?' }), { type: NEEDS_HELP_EVENT, payload: { question: 'Second?' } }, { type: 'agent.present', payload: { card: { key: 'needs-help', body: '```agent-needs-help\n{oops\n```' } } }];
        expect(needsHelpOf(events)?.question).toBe('Second?');
        expect(needsHelpOf([card({})])).toBeNull();
        expect(needsHelpOf([{ type: 'agent.prompt', payload: {} }])).toBeNull();
        expect(needsHelpOf([])).toBeNull();
    });
});
