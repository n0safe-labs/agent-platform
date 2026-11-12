import { z } from 'zod';
import { REVIEW_SEVERITIES, type ReviewFinding, type ReviewSeverity } from '@agent-platform/plugin-sdk';
import { validateArtifactPath } from './artifact';

/**
 * Structured review findings emitted by the reviewer agent in its final output.
 *
 * The agent holds no credentials: it can only REPORT. The controller parses this block, treats it as untrusted, and
 * publishes it (inline comments + check run) itself. Findings that cannot be attached to a real line are downgraded to
 * summary-only instead of failing the whole review.
 *
 * Format (a fenced block anywhere in the final answer):
 *
 *     ```agent-review
 *     {"summary":"...","findings":[{"severity":"major","title":"...","body":"...","file":"src/a.ts","line":42}]}
 *     ```
 */
export const MAX_FINDINGS_PARSED = 100;

/** The name of the status check a review reports: what branch protection requires. */
export const REVIEW_CHECK_NAME = 'Agent review';

const findingSchema = z.object({
    severity: z.enum(REVIEW_SEVERITIES),
    title: z.string().trim().min(3).max(200),
    body: z.string().trim().min(1).max(8000),
    file: z.string().min(1).max(4096),
    line: z.coerce.number().int().positive().max(10_000_000).optional(),
    suggestion: z.string().max(8000).optional(),
});

const reviewBlockSchema = z.object({
    summary: z.string().trim().max(20_000).default(''),
    findings: z.array(z.unknown()).max(MAX_FINDINGS_PARSED).default([]),
});

export interface ParsedReview {
    summary: string;
    findings: ReviewFinding[];
    /** Human-readable reasons for anything ignored (never silently dropped). */
    problems: string[];
}

const FENCE = /```agent-review[ \t]*\r?\n([\s\S]*?)```/g;

export function parseReviewFindings(output: string | null | undefined): ParsedReview {
    const result: ParsedReview = { summary: '', findings: [], problems: [] };
    if (!output) return result;

    for (const match of output.matchAll(FENCE)) {
        let json: unknown;
        try {
            json = JSON.parse(match[1]);
        } catch {
            result.problems.push('agent-review block is not valid JSON');
            continue;
        }
        const block = reviewBlockSchema.safeParse(json);
        if (!block.success) {
            result.problems.push('agent-review block has an invalid shape or too many findings');
            continue;
        }
        if (block.data.summary && !result.summary) result.summary = block.data.summary;
        block.data.findings.forEach((raw, index) => {
            const parsed = findingSchema.safeParse(raw);
            if (!parsed.success) {
                result.problems.push(`finding #${index + 1} is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
                return;
            }
            const finding = parsed.data;
            // The agent cannot point outside the repository: such a finding is still shown, just not on a line.
            if (!validateArtifactPath(finding.file).ok) {
                result.problems.push(`finding #${index + 1} points at an invalid path (${finding.file.slice(0, 80)})`);
                result.findings.push({ ...finding, file: '', line: undefined });
                return;
            }
            result.findings.push(finding);
        });
    }
    return result;
}

/** Remove review blocks so they are not echoed into the public comment verbatim. */
export function stripReviewBlocks(output: string): string {
    return output.replace(FENCE, '').trim();
}

const SEVERITY_RANK: Record<ReviewSeverity, number> = { critical: 0, major: 1, minor: 2, info: 3 };

/** Worst first, then by file, so a reader sees what matters at the top. */
export function sortFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
    return [...findings].sort(
        (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0),
    );
}

/**
 * Whether a review blocks a merge. A critical or major finding does; minor and info do not, so the check stays useful
 * as a required status instead of blocking on style nits.
 */
export function reviewConclusion(findings: readonly ReviewFinding[]): 'failure' | 'success' {
    return findings.some((finding) => finding.severity === 'critical' || finding.severity === 'major') ? 'failure' : 'success';
}

const ICON: Record<ReviewSeverity, string> = { critical: '🟥', major: '🟧', minor: '🟨', info: '🟦' };

/** The review summary posted on the change (one comment, rewritten on each run). */
export function renderReviewSummary(input: {
    botName: string;
    summary: string;
    findings: readonly ReviewFinding[];
    inlinePosted: number;
    problems?: readonly string[];
}): string {
    const counts = input.findings.reduce<Record<string, number>>((acc, finding) => ({ ...acc, [finding.severity]: (acc[finding.severity] ?? 0) + 1 }), {});
    const tally = REVIEW_SEVERITIES.filter((severity) => counts[severity]).map((severity) => `${ICON[severity]} ${counts[severity]} ${severity}`);
    const lines: string[] = [`## Review by ${input.botName}`, '', tally.length ? tally.join(' · ') : 'No problems found.'];
    if (input.summary.trim()) lines.push('', input.summary.trim());
    const listed = sortFindings(input.findings);
    if (listed.length) {
        lines.push('', '### Findings', '');
        for (const finding of listed) {
            const where = finding.file ? ` \`${finding.file}${finding.line ? `:${finding.line}` : ''}\`` : '';
            lines.push(`- ${ICON[finding.severity]} **${finding.title}**${where}`);
        }
        const unattached = listed.filter((finding) => !finding.file || !finding.line).length;
        if (unattached) lines.push('', `_${unattached} finding${unattached === 1 ? '' : 's'} could not be attached to a line; the details are above and in the review._`);
        if (input.inlinePosted) lines.push('', `_${input.inlinePosted} inline comment${input.inlinePosted === 1 ? '' : 's'} posted on the changed lines._`);
    }
    if (input.problems?.length) {
        lines.push('', '### Findings the platform could not use', '');
        for (const problem of input.problems.slice(0, 10)) lines.push(`- ${problem}`);
    }
    return lines.filter((line) => line !== undefined).join('\n');
}
