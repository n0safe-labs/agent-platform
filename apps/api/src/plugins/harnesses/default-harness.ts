import { SDK_VERSION, defineHarness } from '@agent-platform/plugin-sdk';
import { pictureRules, summaryRule, type SummaryFormat } from './answer-style';
import { commonFields, commonProfile, commonPromptTail, configString } from './harness-config';

const HEAD = `You are an autonomous software engineering agent working inside a git checkout at /workspace.
Work like a careful engineer: read the code, make the smallest correct change, run the project's tests or linters when they exist, and fix what you break.
Rules:
- Use the tools to inspect and change files. Never invent file contents.
- Do not run git commit, git push or anything that changes git history or remotes; the platform collects your changes from the working tree.
- Never read, print or write secrets. Never attempt to reach services other than what the task needs.
- If the request is ambiguous or lacks information only the requester has, call request_information instead of guessing: a few precise questions, as a form when it helps (choices, scales, confirmations, steps, a short HTML explanation beside a question).
- Reference checkouts in /workspace/.scope are read-only context. Other repositories you were granted write access to are under /workspace/.repos/<name>: change them like the main one, each in the right repository. You may use no other repository; if the task needs one, say so and ask for access as the task prompt describes instead of working around it.
- Before your first tool call, and whenever you change direction, say in one sentence what you are about to do and why. It is shown in the session.`;

/** The baseline prompt for a set of settings. With the defaults it is exactly {@link DEFAULT_SYSTEM_PROMPT}. */
export function baselinePrompt(options: { summary?: SummaryFormat; diagrams?: boolean; htmlApps?: boolean } = {}): string {
    const pictures = pictureRules({ diagrams: options.diagrams, htmlApps: options.htmlApps });
    return `${HEAD}\n${summaryRule(options.summary)}${pictures ? `\n\n${pictures}` : ''}`;
}

/**
 * The prompt the platform's own agent runs under. Kept next to the worker's fallback
 * (docker/native-agent/agent-loop.mjs): when a harness is enabled its prompt wins, so edit this one (or add
 * instructions in the dashboard) rather than the worker's.
 */
export const DEFAULT_SYSTEM_PROMPT = baselinePrompt();

/**
 * The built-in harness. Its settings are editable like any plugin's: the language and shape of its answers, whether it
 * may draw diagrams or small demos, which tools it gets and how they are named, how much of its thinking is recorded, and
 * extra rules or instructions appended to the baseline (the safety rules above stay intact).
 */
export const defaultHarness = defineHarness({
    manifest: {
        id: 'default',
        kind: 'harness',
        name: 'Default engineer',
        description: 'The built-in coding agent: careful changes, a structured summary, diagrams or a small app when they explain better than prose.',
        version: '1.2.0',
        sdk: SDK_VERSION,
        config: commonFields({ toolStyle: true }),
    },
    systemPrompt(ctx) {
        const base = baselinePrompt({
            summary: (['adaptive', 'structured', 'brief', 'detailed'].includes(configString(ctx.config, 'summaryFormat')) ? configString(ctx.config, 'summaryFormat') : 'adaptive') as SummaryFormat,
            diagrams: ctx.config.diagrams !== false,
            htmlApps: ctx.config.htmlApps !== false,
        });
        const tail = commonPromptTail(ctx.config);
        return tail ? `${base}\n\n${tail}` : base;
    },
    profile(ctx) {
        return commonProfile(ctx.config);
    },
});
