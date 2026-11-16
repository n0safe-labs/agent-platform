/**
 * What one conversation spends: model calls, estimated tokens, estimated cost and each sub-agent's share.
 * Assistant tokens are estimated from the text in the thread; sub-agent tokens are the job's own reported usage.
 */

import { estimateCost, type ModelPrice } from '@agent-platform/api-contracts';
import type { SubAgent } from './assistant-agent';

export interface UsageMessage {
    role: 'user' | 'assistant' | 'tool';
    content: string;
    toolCalls?: unknown;
}

export interface TokenUsage {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
}

export const CHARS_PER_TOKEN = 4;
/** System prompt and tool schemas, counted once per model call; a deliberately round estimate. */
export const CALL_OVERHEAD_TOKENS = 900;
export const DEFAULT_USAGE_CAP_USD = 2;
export const USAGE_WARN_PERCENT = 80;

export const estimateTokens = (text: string): number => (text.trim() ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0);

/**
 * One assistant message is one model call. Its input is everything before it (plus the fixed per-call overhead);
 * its output is its own words and the tool arguments it asked for. A stop message counts as the call that produced it.
 */
export function conversationUsage(messages: ReadonlyArray<UsageMessage>): TokenUsage {
    let calls = 0;
    let input = 0;
    let output = 0;
    let context = 0;
    for (const message of messages) {
        if (message.role === 'assistant') {
            calls += 1;
            input += context + CALL_OVERHEAD_TOKENS;
            const produced = estimateTokens(message.content) + (message.toolCalls ? estimateTokens(JSON.stringify(message.toolCalls)) : 0);
            output += produced;
            context += produced;
        } else {
            context += estimateTokens(message.content);
        }
    }
    return { calls, inputTokens: input, outputTokens: output, totalTokens: input + output };
}

/** USD for a token count at the operator's prices; null when no price matches the model. */
export function usageCost(usage: Pick<TokenUsage, 'inputTokens' | 'outputTokens'>, price: ModelPrice | null): number | null {
    if (!price) return null;
    return Math.round(estimateCost({ promptTokens: usage.inputTokens, completionTokens: usage.outputTokens }, price) * 1e6) / 1e6;
}

export interface AgentUsageShare {
    jobId: string;
    title: string;
    inputTokens: number;
    outputTokens: number;
    tokens: number;
    costUsd: number | null;
    /** Share of the reported sub-agent tokens, 0 when none reported any. */
    percent: number;
}

/** Per sub-agent share of the reported usage; agents whose host reported nothing are shown with zero, not hidden. */
export function agentUsageShares(agents: ReadonlyArray<Pick<SubAgent, 'jobId' | 'title' | 'usage'>>, price: ModelPrice | null): AgentUsageShare[] {
    const rows = agents.map((agent) => {
        const usage = agent.usage;
        const inputTokens = usage?.inputTokens ?? 0;
        const outputTokens = usage?.outputTokens ?? 0;
        return {
            jobId: agent.jobId,
            title: agent.title,
            inputTokens,
            outputTokens,
            tokens: inputTokens + outputTokens,
            costUsd: usage ? usageCost({ inputTokens, outputTokens }, price) : null,
        };
    });
    const total = rows.reduce((sum, row) => sum + row.tokens, 0);
    return rows
        .map((row) => ({ ...row, percent: total ? Math.round((row.tokens / total) * 1000) / 10 : 0 }))
        .sort((a, b) => b.tokens - a.tokens || a.title.localeCompare(b.title));
}

export interface ConversationUsageSummary {
    assistant: TokenUsage;
    agents: AgentUsageShare[];
    agentTokens: number;
    agentCostUsd: number | null;
    totalTokens: number;
    /** Null when the assistant model has no price and no sub-agent reported a priced usage. */
    totalCostUsd: number | null;
}

export function conversationUsageSummary(messages: ReadonlyArray<UsageMessage>, agents: ReadonlyArray<Pick<SubAgent, 'jobId' | 'title' | 'usage'>>, price: ModelPrice | null): ConversationUsageSummary {
    const assistant = conversationUsage(messages);
    const shares = agentUsageShares(agents, price);
    const agentTokens = shares.reduce((sum, share) => sum + share.tokens, 0);
    const withTokens = shares.filter((share) => share.tokens > 0);
    const agentCostUsd = withTokens.length && withTokens.every((share) => share.costUsd !== null) ? withTokens.reduce((sum, share) => sum + (share.costUsd ?? 0), 0) : null;
    const assistantCost = usageCost(assistant, price);
    const assistantPriced = assistant.calls === 0 || assistantCost !== null;
    const agentsPriced = agentTokens === 0 || agentCostUsd !== null;
    const totalCostUsd = assistantPriced && agentsPriced ? (assistantCost ?? 0) + (agentCostUsd ?? 0) : null;
    return {
        assistant,
        agents: shares,
        agentTokens,
        agentCostUsd,
        totalTokens: assistant.totalTokens + agentTokens,
        totalCostUsd,
    };
}

export type UsagePressure = 'ok' | 'warn' | 'over';

export interface PressureResult {
    percent: number | null;
    state: UsagePressure;
}

/** How close a conversation is to its cap; no cap is "ok" rather than a fake percentage. */
export function budgetPressure(spentUsd: number, capUsd: number | null | undefined): PressureResult {
    if (!capUsd || capUsd <= 0) return { percent: null, state: 'ok' };
    const percent = Math.round((spentUsd / capUsd) * 1000) / 10;
    return { percent, state: percent >= 100 ? 'over' : percent >= USAGE_WARN_PERCENT ? 'warn' : 'ok' };
}

export const compactTokens = (value: number): string => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : String(Math.round(value)));

const CAP_PREFIX = 'ap-assistant-cap:';

export function readUsageCap(conversationId: string | null): number {
    if (typeof window === 'undefined' || !conversationId) return DEFAULT_USAGE_CAP_USD;
    try {
        const value = Number(window.localStorage.getItem(`${CAP_PREFIX}${conversationId}`));
        return Number.isFinite(value) && value > 0 ? value : DEFAULT_USAGE_CAP_USD;
    } catch {
        return DEFAULT_USAGE_CAP_USD;
    }
}

export function writeUsageCap(conversationId: string | null, capUsd: number): void {
    if (typeof window === 'undefined' || !conversationId) return;
    try {
        if (Number.isFinite(capUsd) && capUsd > 0) window.localStorage.setItem(`${CAP_PREFIX}${conversationId}`, String(capUsd));
        else window.localStorage.removeItem(`${CAP_PREFIX}${conversationId}`);
    } catch {
        /* storage blocked */
    }
}
