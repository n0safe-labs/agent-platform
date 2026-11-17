import { describe, expect, it } from 'vitest';
import { DEFAULT_MODES, MODE_OPTIONS, modeDescription, modeLabel, toggleMode, type AgentModes } from './assistant-modes';

const modes = (autoAgents: boolean, planMode: boolean): AgentModes => ({ autoAgents, planMode });

describe('the one mode control', () => {
    it('names the current mode, so the trigger never needs extra labels', () => {
        expect(modeLabel(modes(true, false))).toBe('Auto agents');
        expect(modeLabel(modes(false, false))).toBe('Direct');
        expect(modeLabel(modes(true, true))).toBe('Plan · Auto');
        expect(modeLabel(modes(false, true))).toBe('Plan first');
    });

    it('describes the mode in one sentence', () => {
        expect(modeDescription(modes(false, true))).toContain('proposes a plan');
        expect(modeDescription(modes(true, false))).toContain('sub-agents');
        expect(modeDescription(modes(false, false))).toContain('directly');
    });

    it('toggles one switch without disturbing the other', () => {
        expect(toggleMode(DEFAULT_MODES, 'planMode')).toEqual(modes(true, true));
        expect(toggleMode(modes(true, true), 'autoAgents')).toEqual(modes(false, true));
        expect(toggleMode(modes(true, false), 'autoAgents')).toEqual(modes(false, false));
    });

    it('lists both switches once, matching the stored shape', () => {
        expect(MODE_OPTIONS.map((option) => option.key)).toEqual(['planMode', 'autoAgents']);
        expect(MODE_OPTIONS.every((option) => option.on && option.off && option.label)).toBe(true);
    });
});
