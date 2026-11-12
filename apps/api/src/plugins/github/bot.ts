import type { BotIdentity as SdkBotIdentity } from '@agent-platform/plugin-sdk';

/**
 * The bot: the platform's GitHub App seen as a teammate with a clear name.
 *
 * - Tag it:      `@<slug>` in an issue, PR or comment.
 * - Hand over:   apply the `<slug>` label (and `<slug>-review` for triage only).
 * - Assign it:   GitHub cannot assign an App's bot account, so an optional real "machine user"
 *                account can be linked; assigning issues/PRs to that account triggers the bot.
 *
 * Everything below is DERIVED from the App slug, so none of it is ever typed in by hand.
 */

export const BOT_NAME_MAX = 34; // GitHub's limit for an App name
const RESERVED = new Set(['github', 'copilot', 'dependabot', 'admin', 'administrator', 'system', 'support', 'security', 'staff', 'bot', 'null', 'undefined']);

export type BotNameCheck = { ok: true; slug: string } | { ok: false; reason: string };

/** Letters, digits and single dashes; 3-34 chars; must start/end alphanumeric. The slug is the lower-cased name. */
export function validateBotName(name: string): BotNameCheck {
    const value = name.trim();
    if (value.length < 3) return { ok: false, reason: 'Use at least 3 characters' };
    if (value.length > BOT_NAME_MAX) return { ok: false, reason: `Use at most ${BOT_NAME_MAX} characters` };
    if (!/^[A-Za-z0-9-]+$/.test(value)) return { ok: false, reason: 'Only letters, digits and dashes are allowed' };
    if (!/^[A-Za-z0-9]/.test(value) || !/[A-Za-z0-9]$/.test(value)) return { ok: false, reason: 'Start and end with a letter or digit' };
    if (value.includes('--')) return { ok: false, reason: 'No double dashes' };
    const slug = value.toLowerCase();
    if (RESERVED.has(slug)) return { ok: false, reason: `"${value}" is reserved` };
    return { ok: true, slug };
}

export interface BotSource {
    slug: string;
    name: string;
    appId: string;
    ownerLogin?: string | null;
    assigneeLogin?: string | null;
    assigneeGithubId?: number | null;
    /** A connected real account that speaks as the bot (comments, assignments, mentions). */
    speaker?: { login: string; id: number } | null;
}

/** The bot as the platform uses it. Same shape as the plugin SDK's BotIdentity. */
export type BotIdentity = SdkBotIdentity;

export function botIdentity(source: BotSource): BotIdentity {
    const slug = source.slug.toLowerCase();
    const speaker = source.speaker ?? null;
    // When a real account speaks as the bot, ITS login is what people tag and assign; assignment to it is
    // automatic (no separate machine user to link).
    const assignee = speaker
        ? { login: speaker.login, id: speaker.id }
        : source.assigneeLogin && typeof source.assigneeGithubId === 'number'
          ? { login: source.assigneeLogin, id: source.assigneeGithubId }
          : null;
    return {
        name: source.name,
        slug,
        handle: speaker ? `@${speaker.login}` : `@${slug}`,
        // Both reach the bot: the App's own handle and, when connected, the speaking account's.
        mentionHandles: [...new Set([`@${slug}`, speaker ? `@${speaker.login}` : `@${slug}`])],
        triggerLabel: slug,
        triageLabel: `${slug}-review`,
        botLogin: `${slug}[bot]`,
        avatarUrl: speaker ? `https://github.com/${encodeURIComponent(speaker.login)}.png?size=128` : `https://avatars.githubusercontent.com/in/${encodeURIComponent(source.appId)}`,
        ownerLogin: source.ownerLogin ?? null,
        assignee,
        speaksAs: speaker ? 'account' : 'app',
        speakerLogin: speaker ? speaker.login : `${slug}[bot]`,
    };
}

/** Label colours used when the platform creates its labels in a repository. */
export const TRIGGER_LABEL = { color: '5b8cff', description: 'Hand this to the bot' } as const;
export const TRIAGE_LABEL = { color: 'f1c40f', description: 'Ask the bot to triage (no code changes)' } as const;
