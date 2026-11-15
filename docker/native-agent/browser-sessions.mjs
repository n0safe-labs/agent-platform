// Named browser investigation sessions: an in-memory registry only. The worker keeps ONE live page, so a session is a
// label that groups notes and screenshots of one line of investigation (login flow, checkout bug...). It does not
// create, switch or close browser pages, and it holds nothing across the run. Kept deliberately small so it cannot
// interfere with the page policy in browser-tool.mjs; a page back-end can be added behind the same names later.

export const MAX_SESSIONS = 20;
export const MAX_NOTES_PER_SESSION = 20;
export const MAX_SCREENSHOTS_PER_SESSION = 50;
const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/** @param {{now?: () => string}} options */
export function createSessionRegistry({ now = () => new Date().toISOString() } = {}) {
    const sessions = new Map();
    let current = null;
    let created = 0;

    const clean = (name) => String(name ?? '').trim().slice(0, 40);
    const requireName = (name) => {
        const cleaned = clean(name);
        if (!SESSION_NAME.test(cleaned)) throw new Error('session name must be 1-40 letters, digits, spaces, dot, dash or underscore');
        return cleaned;
    };
    const entry = (name) => sessions.get(name) ?? null;

    const start = (name) => {
        const cleaned = requireName(name);
        if (!sessions.has(cleaned)) {
            if (sessions.size >= MAX_SESSIONS) throw new Error(`at most ${MAX_SESSIONS} sessions; end one first`);
            const startedAt = now();
            sessions.set(cleaned, { name: cleaned, id: `s${++created}`, startedAt, lastUsed: startedAt, notes: [], screenshots: [] });
        }
        current = cleaned;
        sessions.get(cleaned).lastUsed = now();
        return sessions.get(cleaned);
    };

    const use = (name) => {
        const cleaned = clean(name);
        if (!sessions.has(cleaned)) throw new Error(`no session named "${cleaned}"; start it first`);
        current = cleaned;
        sessions.get(cleaned).lastUsed = now();
        return sessions.get(cleaned);
    };

    const note = (text) => {
        const body = String(text ?? '').trim().slice(0, 500);
        if (!body) throw new Error('note text is required');
        const session = current ? sessions.get(current) : start('default');
        session.notes.push(body);
        if (session.notes.length > MAX_NOTES_PER_SESSION) session.notes.splice(0, session.notes.length - MAX_NOTES_PER_SESSION);
        session.lastUsed = now();
        return session;
    };

    const screenshot = (file) => {
        const path = String(file ?? '').trim();
        if (!path) return null;
        const session = current ? sessions.get(current) : start('default');
        session.screenshots.push(path);
        if (session.screenshots.length > MAX_SCREENSHOTS_PER_SESSION) session.screenshots.splice(0, session.screenshots.length - MAX_SCREENSHOTS_PER_SESSION);
        session.lastUsed = now();
        return session;
    };

    const end = (name) => {
        const cleaned = clean(name) || current;
        if (!cleaned || !sessions.has(cleaned)) throw new Error(`no session named "${cleaned}"`);
        const [last] = [...sessions.values()].filter((session) => session.name === cleaned);
        sessions.delete(cleaned);
        if (current === cleaned) current = null;
        return last;
    };

    const list = () => [...sessions.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.name.localeCompare(b.name));

    const format = () => {
        const all = list();
        if (!all.length) return 'No browser sessions yet. Start one with browser_session {action:"start", name:"login"}.';
        return [
            `browser sessions (${all.length}; one live page, sessions only group notes and screenshots): current: ${current ?? 'none'}`,
            ...all.map((session) => {
                const marker = session.name === current ? '* ' : '  ';
                return `${marker}${session.name} [${session.id}] started ${session.startedAt}, ${session.notes.length} note(s), ${session.screenshots.length} screenshot(s)${session.notes.length ? `, last note: ${session.notes.at(-1)}` : ''}${session.screenshots.length ? `, last screenshot: ${session.screenshots.at(-1)}` : ''}`;
            }),
        ].join('\n');
    };

    return { start, use, note, screenshot, end, list, format, get current() { return current; }, get size() { return sessions.size; } };
}
