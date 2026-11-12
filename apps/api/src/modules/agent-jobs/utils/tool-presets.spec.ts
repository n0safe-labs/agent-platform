import { describe, expect, it } from 'vitest';
import { isToolPreset, narrowTools, presetTools, toolPresetOf } from './tool-presets';

describe('tool presets', () => {
    it('full hands out everything, no-shell drops only the shell, read-only only looks', () => {
        expect(presetTools('full')).toEqual({ tools: null, readOnly: false });
        const noShell = presetTools('no-shell');
        expect(noShell.tools).not.toContain('run_command');
        expect(noShell.tools).toContain('write_file');
        expect(noShell.tools).toContain('git_diff');
        expect(noShell.readOnly).toBe(false);
        const readOnly = presetTools('read-only');
        expect(readOnly.readOnly).toBe(true);
        for (const name of ['write_file', 'replace_in_file', 'delete_file', 'move_file', 'run_command']) expect(readOnly.tools).not.toContain(name);
        expect(readOnly.tools).toContain('read_file');
    });

    it('reads a stored value and treats anything unknown as full', () => {
        expect(toolPresetOf({ toolPreset: 'read-only' })).toBe('read-only');
        expect(toolPresetOf({ toolPreset: 'nonsense' })).toBe('full');
        expect(toolPresetOf(null)).toBe('full');
        expect(isToolPreset('no-shell')).toBe(true);
        expect(isToolPreset(3)).toBe(false);
    });
});

describe('narrowTools', () => {
    it('allows what both allow', () => {
        expect(narrowTools(['read_file', 'write_file', 'search'], ['read_file', 'search', 'git_diff'])).toEqual(['read_file', 'search']);
    });

    it('is unrestricted only when neither restricts', () => {
        expect(narrowTools(null, null)).toBeNull();
        expect(narrowTools(undefined, [])).toBeNull();
        expect(narrowTools(['read_file'], null)).toEqual(['read_file']);
        expect(narrowTools(null, ['search'])).toEqual(['search']);
    });

    it('lets the preset win when the two share nothing, never opening everything', () => {
        expect(narrowTools(['write_file'], ['read_file'])).toEqual(['read_file']);
    });
});
