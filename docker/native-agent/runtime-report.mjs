// What the runtime's own safeguards did during a run, as one living card: arguments repaired, oversized outputs
// summarised, the model downgraded for a cheap phase, a failure-memory warning injected, the test-fix loop triggered.
// Bounded, and the fenced payload is the same shape the API telemetry and the dashboard read.
export const RUNTIME_FEATURES_FENCE = /```agent-runtime-features\s*\n([\s\S]*?)```/;
const LIMITS = { repairs: 20, summaries: 10, downgrades: 5, failures: 10 };

const cap = (list, max) => list.slice(-max);

/** The payload of the card, bounded and JSON-safe. */
export function runtimeFeaturePayload(state = {}) {
    return {
        repairs: (state.repairs ?? []).slice(-LIMITS.repairs),
        summaries: (state.summaries ?? []).slice(-LIMITS.summaries),
        downgrades: (state.downgrades ?? []).slice(-LIMITS.downgrades),
        failures: (state.failures ?? []).slice(-LIMITS.failures),
        ...(state.testFix ? { testFix: state.testFix } : {}),
    };
}

export function createRuntimeFeatures() {
    const state = { repairs: [], summaries: [], downgrades: [], failures: [], testFix: null };
    const record = (kind, value) => {
        if (kind === 'repair') state.repairs = cap([...state.repairs, value], LIMITS.repairs);
        else if (kind === 'summary') state.summaries = cap([...state.summaries, value], LIMITS.summaries);
        else if (kind === 'downgrade') state.downgrades = cap([...state.downgrades, value], LIMITS.downgrades);
        else if (kind === 'failure') state.failures = cap([...state.failures, value], LIMITS.failures);
        else if (kind === 'test_fix') state.testFix = value;
        else return false;
        return true;
    };
    const snapshot = () => runtimeFeaturePayload(state);
    const empty = () => !state.repairs.length && !state.summaries.length && !state.downgrades.length && !state.failures.length && !state.testFix;
    const card = () => {
        if (empty()) return null;
        const payload = snapshot();
        const facts = [];
        if (payload.repairs.length) facts.push({ label: 'Args repaired', value: String(payload.repairs.length) });
        if (payload.summaries.length) facts.push({ label: 'Outputs summarised', value: String(payload.summaries.length) });
        if (payload.downgrades.length) facts.push({ label: 'Model switches', value: String(payload.downgrades.length) });
        if (payload.failures.length) facts.push({ label: 'Failure warnings', value: String(payload.failures.length) });
        if (payload.testFix) facts.push({ label: 'Test-fix loop', value: payload.testFix.remaining ? `${payload.testFix.remaining} failing after repair` : payload.testFix.triggered ? 'ran one repair turn' : 'not needed' });
        const lines = ['Runtime safeguards applied to this run:'];
        for (const repair of payload.repairs) lines.push(`- repaired ${repair.tool} arguments before dispatch (${repair.repairs?.length ?? 0} fix${repair.repairs?.length === 1 ? '' : 'es'})`);
        for (const summary of payload.summaries) lines.push(`- summarised ${summary.tool} output (${summary.chars} chars)${summary.rawPath ? `; raw kept at \`${summary.rawPath}\`` : ''}`);
        for (const downgrade of payload.downgrades) lines.push(`- ${downgrade.phase ?? 'low-risk'} phase ran on \`${downgrade.to}\` instead of \`${downgrade.from}\` (${downgrade.reason})`);
        for (const failure of payload.failures) lines.push(`- warned about a similar past failure before a risky call (${failure.ids.join(', ')})`);
        if (payload.testFix) lines.push(payload.testFix.remaining ? `- test-fix loop: ${payload.testFix.remaining} check failure${payload.testFix.remaining === 1 ? '' : 's'} remain after one repair turn` : payload.testFix.triggered ? '- test-fix loop: one repair turn ran' : '- test-fix loop: no targeted check failed');
        const body = `${lines.join('\n')}\n\n\`\`\`agent-runtime-features\n${JSON.stringify(payload)}\n\`\`\``;
        return {
            key: 'runtime-features',
            title: 'Runtime safeguards',
            tone: payload.testFix?.remaining || payload.failures.length ? 'warning' : 'info',
            body,
            ...(facts.length ? { facts } : {}),
        };
    };
    return { record, snapshot, card };
}
