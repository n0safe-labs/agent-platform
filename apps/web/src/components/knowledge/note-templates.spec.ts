import { describe, expect, it } from 'vitest';
import { NOTE_TEMPLATES, templateBodyOf } from './note-templates';

describe('note templates', () => {
    it('offers the four built-in templates, each with a distinct id and text', () => {
        expect(NOTE_TEMPLATES.map((template) => template.id)).toEqual(['runbook', 'decision', 'investigation', 'conventions']);
        expect(new Set(NOTE_TEMPLATES.map((template) => template.id)).size).toBe(4);
        for (const template of NOTE_TEMPLATES) {
            expect(template.name.trim()).not.toBe('');
            expect(template.description.trim()).not.toBe('');
            expect(template.body).toMatch(/^# /);
        }
    });

    it('returns the body of a template, and nothing for a blank or unknown choice', () => {
        expect(templateBodyOf('runbook')).toContain('## Steps');
        expect(templateBodyOf('')).toBe('');
        expect(templateBodyOf('missing')).toBe('');
    });
});
