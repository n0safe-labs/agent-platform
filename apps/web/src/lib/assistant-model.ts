/** Which provider, model and harness a conversation asks for, and whether the server can honour it. Pure, plus storage. */

export interface ModelChoice {
    provider: string;
    model: string;
    harness: string;
}

export const EMPTY_CHOICE: ModelChoice = { provider: '', model: '', harness: '' };

export interface ChoiceFacts {
    providers: ReadonlyArray<{ id: string; name: string; ready: boolean }>;
    /** Models of the chosen provider, when they were listed. */
    models: ReadonlyArray<{ id: string; label: string }>;
    harnesses: ReadonlyArray<{ id: string; name: string; enabled: boolean }>;
    /** What the server will really use; null when it cannot run the assistant. */
    effective: { provider: string | null; model: string | null } | null;
}

/** One sentence when the choice cannot be honoured, null when it can (or nothing was chosen). */
export function choiceWarning(choice: ModelChoice, facts: ChoiceFacts): string | null {
    if (choice.provider) {
        const provider = facts.providers.find((entry) => entry.id === choice.provider);
        if (!provider) return `${choice.provider} is not installed or enabled; the server will pick another provider.`;
        if (!provider.ready) return `${provider.name} is not ready; the server will pick another provider.`;
        if (choice.model && facts.models.length > 0 && !facts.models.some((entry) => entry.id === choice.model)) return `${provider.name} does not offer ${choice.model}; the server will use its default model.`;
    }
    if (choice.model && !choice.provider) return 'Pick a provider first, or the model is ignored.';
    if (choice.harness) {
        const harness = facts.harnesses.find((entry) => entry.id === choice.harness);
        if (!harness) return `${choice.harness} is not installed; jobs will use the default harness.`;
        if (!harness.enabled) return `${harness.name} is disabled; jobs will use the default harness.`;
    }
    return null;
}

export const choiceLabel = (choice: ModelChoice, effective: ChoiceFacts['effective']): string => {
    if (choice.provider) return [choice.provider, choice.model].filter(Boolean).join(' · ');
    if (effective?.provider) return `Auto · ${[effective.provider, effective.model].filter(Boolean).join(' · ')}`;
    return 'Auto';
};

const KEY_PREFIX = 'ap-assistant-model:';

export function readChoice(conversationId: string | null): ModelChoice {
    if (typeof window === 'undefined' || !conversationId) return EMPTY_CHOICE;
    try {
        const raw = window.localStorage.getItem(`${KEY_PREFIX}${conversationId}`);
        if (!raw) return EMPTY_CHOICE;
        const parsed = JSON.parse(raw) as Partial<ModelChoice>;
        return { provider: String(parsed.provider ?? ''), model: String(parsed.model ?? ''), harness: String(parsed.harness ?? '') };
    } catch {
        return EMPTY_CHOICE;
    }
}

export function writeChoice(conversationId: string | null, choice: ModelChoice): void {
    if (typeof window === 'undefined' || !conversationId) return;
    try {
        const key = `${KEY_PREFIX}${conversationId}`;
        if (!choice.provider && !choice.model && !choice.harness) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify(choice));
    } catch {
        /* storage blocked */
    }
}
