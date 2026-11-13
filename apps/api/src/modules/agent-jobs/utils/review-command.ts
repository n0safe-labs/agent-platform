import { parseReviewTarget, type ReviewTarget } from './review-target';

/**
 * What a person can write on a ticket or pull request to ask for a review or a test run of something else, after the bot's
 * handle (or the comment command):
 *
 *   review release v1.4.0 [since v1.3.2]       a release against the one before it (or the one named)
 *   review range main..release/1.4              everything between two refs
 *   review commits 1a2b3c4 5d6e7f8              an explicit list of commits
 *   review ticket                               this ticket: is it clear, complete, testable?
 *   test [on staging]                           test what this ticket or pull request delivers
 *   test release v1.4.0 [on staging]            test a release
 *   ... focus: the checkout flow                what to look at first (everything after "focus:")
 *
 * A bare `review` is NOT a command: on a pull request it already means "review it" and keeps meaning that.
 */
export interface ReviewCommand {
    target: ReviewTarget;
    test: boolean;
    environment: string | null;
    focus: string | null;
}

const ENV = /(?:^|\s+)on\s+([A-Za-z0-9][A-Za-z0-9._-]{0,39})\s*$/i;

export function parseReviewCommand(text: string | null | undefined, current: { number: number; kind: 'issue' | 'pull_request' }): ReviewCommand | null {
    if (!text) return null;
    let rest = text.replace(/\s+/g, ' ').trim();
    const verb = /^(review|test)\b\s*(.*)$/i.exec(rest);
    if (!verb) return null;
    const test = verb[1].toLowerCase() === 'test';
    rest = verb[2];

    let focus: string | null = null;
    const focusAt = /\bfocus:\s*(.+)$/i.exec(rest);
    if (focusAt) {
        focus = focusAt[1].trim().slice(0, 1500) || null;
        rest = rest.slice(0, focusAt.index).trim();
    }

    let environment: string | null = null;
    const env = ENV.exec(rest);
    if (env) {
        environment = env[1].toLowerCase();
        rest = rest.slice(0, env.index).trim();
    }

    const here: ReviewTarget = current.kind === 'pull_request' ? { type: 'pull_request', number: current.number } : { type: 'ticket', number: current.number };
    let target: ReviewTarget | null = null;

    const release = /^release\s+(\S+)(?:\s+(?:since|from|against)\s+(\S+))?$/i.exec(rest);
    const range = /^range\s+(\S+?)\.{2,3}(\S+)$/i.exec(rest);
    const commits = /^commits?\s+(.+)$/i.exec(rest);
    if (release) target = parseReviewTarget({ type: 'release', tag: release[1], ...(release[2] ? { previousTag: release[2] } : {}) });
    else if (range) target = parseReviewTarget({ type: 'range', base: range[1], head: range[2] });
    else if (commits) target = parseReviewTarget({ type: 'commits', shas: commits[1].split(/[\s,]+/).filter(Boolean) });
    else if (/^(ticket|issue)$/i.test(rest)) target = { type: 'ticket', number: current.number };
    else if (test && rest === '') target = here;

    if (!target) return null;
    // Reviewing the ticket you are on needs the ticket to be one.
    if (target.type === 'ticket' && current.kind === 'pull_request') return null;
    return { target, test, environment, focus };
}
