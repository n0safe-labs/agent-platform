/** Pure helpers behind the assistant's tool cards: what to show, in which tone. No UI. */
import type { Tone } from '@/components/app/kit';
import { TERMINAL_STATES } from '@/lib/format';

export type IntentKind = 'review' | 'test' | 'investigate' | 'message';

const INTENTS: Record<IntentKind, { label: string; tone: Tone }> = {
    review: { label: 'Review', tone: 'info' },
    test: { label: 'Test', tone: 'ok' },
    investigate: { label: 'Investigation', tone: 'warn' },
    message: { label: 'Job', tone: 'plain' },
};

/** The ribbon of a job card; an unknown intent is just "Job". */
export function intentMeta(intent: string): { kind: IntentKind; label: string; tone: Tone } {
    const kind: IntentKind = intent === 'review' || intent === 'test' || intent === 'investigate' ? intent : 'message';
    return { kind, ...INTENTS[kind] };
}

/** The first `max` characters on a word boundary, flagging whether anything was cut. */
export function excerpt(text: string | null | undefined, max = 220): { text: string; cut: boolean } {
    const value = (text ?? '').trim();
    if (value.length <= max) return { text: value, cut: false };
    const head = value.slice(0, max);
    const space = head.lastIndexOf(' ');
    return { text: `${(space > max * 0.6 ? head.slice(0, space) : head).trimEnd()}…`, cut: true };
}

/** A web address as `host/path` for a button label, without the scheme or a long query. */
export function shortUrl(url: string): string {
    try {
        const parsed = new URL(url);
        const path = parsed.pathname === '/' ? '' : parsed.pathname;
        return `${parsed.host}${path}`.replace(/\/$/, '');
    } catch {
        return url;
    }
}

/** Only addresses a button may open in a new tab. */
export const isWebUrl = (url: string): boolean => /^https?:\/\/[^\s]+$/i.test(url.trim());

export type EnvTone = { tone: Tone; label: string };

/** Status dot of an environment. */
export function environmentStatus(status: string): EnvTone {
    const value = status.trim().toLowerCase();
    if (/^(up|healthy|ok|ready|running|active|online|live)$/.test(value)) return { tone: 'ok', label: status };
    if (/(down|fail|error|unhealthy|offline|broken)/.test(value)) return { tone: 'err', label: status };
    if (/(degrad|warn|slow|deploying|pending|unknown|starting)/.test(value)) return { tone: 'warn', label: status };
    return { tone: 'plain', label: status || 'unknown' };
}

/** Badge for the last test result text ("passed 12/12", "failed: checkout", "never tested"). */
export function testResult(lastResult: string): EnvTone | null {
    const value = lastResult.trim();
    if (!value) return null;
    if (/(fail|error|broken|red)/i.test(value)) return { tone: 'err', label: value };
    if (/(pass|ok|success|green)/i.test(value)) return { tone: 'ok', label: value };
    if (/(never|no test|none|not tested)/i.test(value)) return { tone: 'plain', label: value };
    return { tone: 'info', label: value };
}

/** Kind badge tone: production stands out. */
export function kindTone(kind: string): Tone {
    const value = kind.toLowerCase();
    if (/prod/.test(value)) return 'err';
    if (/stag|preprod|pre-prod|uat/.test(value)) return 'warn';
    if (/prev|review|dev|test/.test(value)) return 'info';
    return 'plain';
}

/** One letter for a project tile when the platform has no icon of ours. */
export function initial(label: string): string {
    return (label.trim().replace(/^[^A-Za-z0-9]+/, '')[0] ?? '?').toUpperCase();
}

export type PlatformKind = 'github' | 'gitlab' | 'gitea' | 'bitbucket' | 'other';

export function platformKind(platform: string | null | undefined): PlatformKind {
    const value = (platform ?? '').toLowerCase();
    if (value.includes('github')) return 'github';
    if (value.includes('gitlab')) return 'gitlab';
    if (value.includes('gitea') || value.includes('forgejo') || value.includes('codeberg')) return 'gitea';
    if (value.includes('bitbucket')) return 'bitbucket';
    return 'other';
}

/** What to put in the composer for "Use this project". */
export function projectPrompt(item: { label: string; platform: string | null }): string {
    return `About ${item.label}: `;
}


/** The `<platform>:<project>` scope for a picked project item. */
export function projectScope(item: { label: string; platform: string | null }): string | null {
    return item.platform ? `${item.platform}:${item.label}` : null;
}

/** Who can do a refused thing, when the reason says so ("only an admin can …"). */
export function refusedWho(reason: string): string | null {
    const match = /\b(?:only|requires?|needs?)\s+(?:an?\s+|the\s+)?(admins?|administrators?|owners?|maintainers?|members?)\b/i.exec(reason);
    if (match) {
        const who = (match[1] ?? '').toLowerCase();
        return who.startsWith('admin') ? 'an administrator' : who.startsWith('owner') ? 'an owner' : who.startsWith('maintainer') ? 'a maintainer' : 'a member';
    }
    return /admin/i.test(reason) ? 'an administrator' : null;
}

const SAVED: Record<string, { label: string }> = {
    environment: { label: 'Environment saved' },
    memory: { label: 'Remembered' },
    message: { label: 'Message sent' },
};

export const savedLabel = (what: string): string => SAVED[what]?.label ?? 'Saved';

export const isTerminalState = (state: string): boolean => TERMINAL_STATES.includes(state);
