import { describe, expect, it } from 'vitest';
import { agentAuthor, MAX_NOTE_BODY, planWrite } from './notes';

const job = 'abcdef12-0000-0000-0000-000000000000';
const page = (author: string | null, body = 'Original') => ({ title: 'Setup', body, author });

describe('planWrite', () => {
    it('creates a page and refuses a duplicate title', () => {
        expect(planWrite({ mode: 'create', jobId: job, title: 'Setup', body: 'x', existing: null })).toMatchObject({ ok: true, author: agentAuthor(job), asNote: false });
        expect(planWrite({ mode: 'create', jobId: job, title: 'Setup', body: 'x', existing: page('user') })).toMatchObject({ ok: false });
        expect(planWrite({ mode: 'create', jobId: job, body: 'x', existing: null })).toMatchObject({ ok: false });
    });
    it('enforces size caps', () => {
        expect(planWrite({ mode: 'create', jobId: job, title: 'a'.repeat(121), body: 'x', existing: null }).ok).toBe(false);
        expect(planWrite({ mode: 'create', jobId: job, title: 'a', body: 'x'.repeat(MAX_NOTE_BODY + 1), existing: null }).ok).toBe(false);
        expect(planWrite({ mode: 'create', jobId: job, title: 'a', body: '  ', existing: null }).ok).toBe(false);
    });
    it('replaces only pages this job wrote', () => {
        expect(planWrite({ mode: 'replace', jobId: job, body: 'New', existing: page(agentAuthor(job)) })).toMatchObject({ ok: true, body: 'New', title: 'Setup' });
        for (const author of ['user', null, 'agent:other']) expect(planWrite({ mode: 'replace', jobId: job, body: 'New', existing: page(author) }).ok).toBe(false);
        expect(planWrite({ mode: 'replace', jobId: job, body: 'New', existing: null }).ok).toBe(false);
    });
    it('appends plainly to its own page and as a separated Agent note to any other', () => {
        const own = planWrite({ mode: 'append', jobId: job, body: 'More', existing: page(agentAuthor(job)) });
        expect(own).toMatchObject({ ok: true, body: 'Original\n\nMore', asNote: false });
        const other = planWrite({ mode: 'append', jobId: job, body: 'More', existing: page('user'), now: new Date('2026-01-02T00:00:00Z') });
        expect(other).toMatchObject({ ok: true, asNote: true });
        expect(other.ok && other.body).toBe('Original\n\n---\n**Agent note** (job abcdef12, 2026-01-02)\n\nMore');
    });
});
