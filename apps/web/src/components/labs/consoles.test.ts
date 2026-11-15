import { describe, expect, it } from 'vitest';
import { LAB_CONSOLES, LAB_CONSOLE_PATHS, isInstalled } from './consoles';

describe('Labs catalogue', () => {
    it('lists every console once each', () => {
        expect(LAB_CONSOLES).toHaveLength(10);
        expect(new Set(LAB_CONSOLE_PATHS).size).toBe(10);
    });
    it('counts a console as installed only when this build registers its path', () => {
        expect(isInstalled('/playbooks', { '/playbooks': {} })).toBe(true);
        expect(isInstalled('/capacity', { '/playbooks': {} })).toBe(false);
    });
});
