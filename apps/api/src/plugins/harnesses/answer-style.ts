/**
 * How an agent's answers are shaped, as prompt text shared by the built-in harnesses.
 *
 * The rule behind every line: the answer is as long as the task needs and no longer. A heading with nothing under it, a
 * diagram that restates a sentence, a demo nobody asked for are noise, in the session, on the ticket and in the pull
 * request alike. Visuals are for the answers that really need one, and then there may be several if each shows something
 * different.
 */
export type SummaryFormat = 'adaptive' | 'structured' | 'brief' | 'detailed';

export const SUMMARY_LABELS: ReadonlyArray<{ value: SummaryFormat; label: string }> = [
    { value: 'adaptive', label: 'Fits the task · short for small changes, fuller for real ones' },
    { value: 'structured', label: 'Structured · what changed, how it was verified, notes' },
    { value: 'brief', label: 'Brief · five short lines at most' },
    { value: 'detailed', label: 'Detailed · structured, with the reasons for each decision' },
];

const REVIEW_NOTE = 'If the task asks for a review or triage, put the findings there instead.';

/** The rule for the final answer. */
export function summaryRule(format: SummaryFormat | string | undefined): string {
    switch (format) {
        case 'structured':
            return `- When you are done, answer with a short, structured summary (no tool call), using this shape when it fits:
  ## What changed
  - the smallest useful description, file by file
  ## How it was verified
  - the commands you ran and their result
  ## Notes
  - anything left, risky or worth a reviewer's attention
  ${REVIEW_NOTE}`;
        case 'brief':
            return `- When you are done, answer in at most five short lines (no tool call): what changed, how you checked it, and anything a reviewer must know. ${REVIEW_NOTE}`;
        case 'detailed':
            return `- When you are done, answer with a structured summary (no tool call), using this shape:
  ## What changed
  - the description, file by file, with the reason for each non-obvious decision
  ## How it was verified
  - the commands you ran and their result
  ## Notes
  - anything left, risky or worth a reviewer's attention, and the files you read but did not change when that helps a reviewer
  ${REVIEW_NOTE}`;
        default:
            return `- When you are done, answer (no tool call) in proportion to the task: one or two sentences for a trivial change, a short note for a real one. Use the headings "What changed", "How it was verified" and "Notes" only when each has something to say, and leave out any that would be empty. Never restate the ticket and never pad. ${REVIEW_NOTE}`;
    }
}

/** The rule for diagrams and demos; empty when neither is allowed. */
export function pictureRules(options: { diagrams?: boolean; htmlApps?: boolean } = {}): string {
    const diagrams = options.diagrams ?? true;
    const demos = options.htmlApps ?? true;
    if (!diagrams && !demos) return '';
    return [
        'Visuals, only when they earn their place:',
        '- Most answers need none. A small fix, a rename or a one-line change never gets a diagram or a demo, and neither does a summary that is already clear in words.',
        ...(diagrams
            ? ['- Use a diagram only when structure is the point and prose would be longer or less clear: how components call each other, a data flow, a state machine, the before and after of a refactor. A fenced mermaid block, valid syntax, plain words as labels.']
            : []),
        ...(demos
            ? ['- Use a small interactive demo only when seeing or touching the behaviour explains it better than words: a fenced html block holding one self-contained document (inline CSS and JS, no network, under about 200 lines).']
            : []),
        '- You may include several when each shows something different and useful; never two that show the same thing, and never one to fill a section. Put each after the explanation it supports, not instead of it.',
        '- The same holds for comments you post and for pull request text: nothing visual unless it helps a reviewer understand what the change alone does not show.',
    ].join('\n');
}
