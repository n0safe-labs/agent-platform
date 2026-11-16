// Context budget accounting: where the tokens actually are (system, history, tools, memory, knowledge) and what a
// compaction would reclaim. The loop uses the same numbers to choose between stubbing old tool results and summarising
// the oldest span; the dashboard shows the sections and the pruning preview.
import { estimateTokens, messageChars, oldestSpan, KEEP_RECENT_TOOL_RESULTS, MIN_STUB_WORTHY_CHARS } from './context.mjs';

export const BUDGET_SECTIONS = ['system', 'history', 'tools', 'memory', 'knowledge'];

const MEMORY_HEADING = /^#{1,3}\s+(what the platform knows|shared context|memor(y|ies)|what earlier runs learned)\b/im;
const KNOWLEDGE_HEADING = /^#{1,3}\s+(knowledge|project notes|knowledge and extra tools)\b/im;

/** Which bucket a message belongs to. Tool calls/results count as `tools`; prompt sections are read from their heading. */
export function sectionOfMessage(message) {
    if (message?.role === 'system') return 'system';
    if (message?.role === 'tool' || (message?.role === 'assistant' && Array.isArray(message?.tool_calls) && message.tool_calls.length)) return 'tools';
    const content = typeof message?.content === 'string' ? message.content : '';
    if (MEMORY_HEADING.test(content)) return 'memory';
    if (KNOWLEDGE_HEADING.test(content)) return 'knowledge';
    return 'history';
}

/**
 * Token usage by section, plus the budget and the largest consumer. Definitions (the tool catalogue) are counted under
 * `tools` because the model pays for them on every call, even though they are not messages.
 */
export function accountContext({ messages = [], definitions = [], budgetTokens = 0, keepRecent = KEEP_RECENT_TOOL_RESULTS } = {}) {
    const totals = Object.fromEntries(BUDGET_SECTIONS.map((name) => [name, 0]));
    for (const message of messages) totals[sectionOfMessage(message)] += Math.ceil(messageChars(message) / 4);
    totals.tools += Math.ceil(JSON.stringify(definitions ?? []).length / 4);
    const total = Object.values(totals).reduce((sum, value) => sum + value, 0);
    const sections = BUDGET_SECTIONS.map((name) => ({ name, tokens: totals[name], pct: total ? totals[name] / total : 0 }));
    const largest = [...sections].sort((left, right) => right.tokens - left.tokens)[0] ?? null;
    return {
        total,
        budgetTokens,
        pctOfBudget: budgetTokens ? total / budgetTokens : 0,
        overBudget: Boolean(budgetTokens) && total > budgetTokens,
        sections,
        largest,
        keepRecent,
    };
}

/** What a compaction would reclaim: old tool-result stubs, then the oldest summarisable span (its note costs ~400). */
export function pruningPreview({ messages = [], budgetTokens = 0, keepRecent = KEEP_RECENT_TOOL_RESULTS } = {}) {
    const toolIndexes = messages.flatMap((message, index) => (message.role === 'tool' ? [index] : []));
    let stubChars = 0;
    let stubs = 0;
    for (const index of toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecent))) {
        const content = typeof messages[index].content === 'string' ? messages[index].content : '';
        if (content.length < MIN_STUB_WORTHY_CHARS || content.startsWith('[earlier output of ')) continue;
        stubChars += Math.max(0, content.length - 90);
        stubs += 1;
    }
    const span = oldestSpan(messages, { keepRecent });
    const spanTokens = span ? estimateTokens(messages.slice(span.start, span.end)) : 0;
    const summaryReclaim = span ? Math.max(0, spanTokens - 400) : 0;
    const total = estimateTokens(messages);
    return {
        stubs,
        stubReclaimTokens: Math.ceil(stubChars / 4),
        summarisable: span,
        summaryReclaimTokens: summaryReclaim,
        reclaimableTokens: Math.ceil(stubChars / 4) + summaryReclaim,
        projectedTokens: Math.max(0, total - Math.ceil(stubChars / 4) - summaryReclaim),
        overBudgetAfter: Boolean(budgetTokens) && Math.max(0, total - Math.ceil(stubChars / 4) - summaryReclaim) > budgetTokens,
    };
}

/** The cheapest useful move for the current report: stub, summarise, or nothing. */
export function chooseCompaction(report, preview) {
    if (!report?.overBudget && report?.pctOfBudget < 0.75) return 'none';
    if (!preview) return report?.overBudget ? 'stub' : 'none';
    if (report.largest?.name === 'tools' && preview.stubs > 0) return 'stub';
    if (preview.summarisable) return 'summarise';
    return preview.stubs > 0 ? 'stub' : 'none';
}

const percent = (value) => `${Math.round(value * 100)}%`;

/** The living card shown on the job: sections, budget and the pruning preview. */
export function budgetCard(report, preview) {
    const rows = report.sections.map((section) => [section.name, String(section.tokens), percent(section.pct)]);
    const body = [
        `Context: about ${report.total} tokens of a ${report.budgetTokens || 'unset'} budget (${percent(report.pctOfBudget)}).`,
        `Largest section: ${report.largest?.name ?? 'none'} (${report.largest?.tokens ?? 0} tokens).`,
        `Pruning preview: ${preview.stubs} old tool result${preview.stubs === 1 ? '' : 's'} can be stubbed (${preview.stubReclaimTokens} tokens)${preview.summarisable ? `, and the oldest span can be summarised (${preview.summaryReclaimTokens} tokens)` : ''}.`,
        `Projected after pruning: ${preview.projectedTokens} tokens${preview.overBudgetAfter ? ' (still over budget)' : ''}.`,
        '',
        '```agent-budget',
        JSON.stringify({ total: report.total, budgetTokens: report.budgetTokens, pctOfBudget: report.pctOfBudget, largest: report.largest?.name ?? null, sections: report.sections.map((section) => ({ name: section.name, tokens: section.tokens, pct: section.pct })), pruning: { stubs: preview.stubs, stubReclaimTokens: preview.stubReclaimTokens, summaryReclaimTokens: preview.summaryReclaimTokens, reclaimableTokens: preview.reclaimableTokens, projectedTokens: preview.projectedTokens, overBudgetAfter: preview.overBudgetAfter } }),
        '```',
    ].join('\n');
    return {
        key: 'context-budget',
        title: 'Context budget',
        tone: report.overBudget ? 'warning' : 'info',
        body,
        table: { columns: ['Section', 'Tokens', 'Share'], rows },
        facts: [
            { label: 'Used', value: `${report.total} / ${report.budgetTokens || '—'}` },
            { label: 'Largest', value: report.largest?.name ?? '—' },
            { label: 'Reclaimable', value: String(preview.reclaimableTokens) },
        ],
    };
}
