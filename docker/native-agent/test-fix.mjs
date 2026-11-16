// Test-fix loop policy: when the platform's targeted checks fail, the agent gets ONE repair turn with the failing
// output, and after that the remaining failures are stated in the final answer. A failed check is never reported as a
// pass, and a second repair turn is never spent.
export const REPAIR_HEADER = 'One or more targeted checks failed on the files you changed. This is your one repair turn: fix the cause, keep the change minimal, and say what you changed. Do not just rerun the same command.';

/** The failing checks of a `runTargetedChecks` outcome (exit code non-zero or timed out). */
export function failedChecks(outcome) {
    return (outcome?.results ?? []).filter((result) => result.code !== 0 || result.timedOut);
}

const tailOf = (result, max) => {
    const lines = String(result?.output ?? '').trim().split('\n');
    const tail = lines.slice(-12).join('\n');
    return tail.length > max ? tail.slice(tail.length - max) : tail;
};

/** The note for the repair turn: what ran, how it ended and the failing output, bounded. */
export function renderTestFixPrompt(outcome, { maxOutputPerCheck = 900 } = {}) {
    const failed = failedChecks(outcome);
    if (!failed.length) return '';
    const lines = [REPAIR_HEADER, '', 'Failing checks:'];
    for (const result of failed) {
        const tail = tailOf(result, maxOutputPerCheck);
        lines.push(`- \`${result.command}\` → ${result.timedOut ? 'timed out' : `exit ${result.code}`}${tail ? `\n${tail.split('\n').map((line) => `  ${line}`).join('\n')}` : ' (no output)'}`);
    }
    return lines.join('\n');
}

/** The section appended to a final answer when the repair turn did not make the checks pass. */
export function renderRemainingChecks(outcome) {
    const failed = failedChecks(outcome);
    if (!failed.length) return '';
    return [
        '**Remaining check failures after one repair turn (reported honestly, not fixed silently):**',
        ...failed.map((result) => `- \`${result.command}\`: ${result.timedOut ? 'timed out' : `exit ${result.code}`}`),
    ].join('\n');
}

/**
 * The decision for one terminal answer: `repair` (checks failed, the repair turn is unused), `report` (checks failed
 * again after the repair turn) or `none`. Pure, so the trigger is testable without a model.
 */
export function checkLoopDecision({ failed = 0, repaired = false, ran = false } = {}) {
    if (!ran || !failed) return 'none';
    return repaired ? 'report' : 'repair';
}
