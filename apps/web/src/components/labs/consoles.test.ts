import { describe, expect, it } from 'vitest';
import { LAB_CONSOLES, LAB_CONSOLE_PATHS, isInstalled } from './consoles';

describe('Labs catalogue', () => {
    it('lists only the operational consoles, once each', () => {
        expect(LAB_CONSOLES.map((console) => console.id)).toEqual(['capacity', 'governance', 'safety', 'quality', 'tool-catalog', 'workflow-runs']);
        expect(new Set(LAB_CONSOLE_PATHS).size).toBe(LAB_CONSOLES.length);
    });
    it('no longer lists pages that moved to Jobs, Delivery, Studio or Knowledge', () => {
        for (const path of ['/releases-center', '/time-travel', '/agent-docs', '/playbooks']) expect(LAB_CONSOLE_PATHS).not.toContain(path);
    });
    it('counts a console as installed only when this build registers its path', () => {
        expect(isInstalled('/workflow-runs', { '/workflow-runs': {} })).toBe(true);
        expect(isInstalled('/capacity', { '/playbooks': {} })).toBe(false);
    });
});
