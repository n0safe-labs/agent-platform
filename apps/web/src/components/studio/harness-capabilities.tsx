/** The five harness capabilities the editor exposes: MCP servers, skills, knowledge, sub-agents and model routing. */
import { Field, SelectField, SwitchField, TextField } from '@/components/app/kit';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { linesOf, num, str } from '@/lib/studio';

export interface HarnessCapabilityDraft {
    mcp: string;
    skills: string;
    hasKnowledge: boolean;
    knowledgeSources: string;
    knowledgeQuery: string;
    knowledgeMaxChars: string;
    hasSubagents: boolean;
    subagentsEnabled: boolean;
    subagentsMax: string;
    subagentRoles: string;
    subagentMaxSteps: string;
    subagentMaxMinutes: string;
    hasModel: boolean;
    modelProvider: string;
    modelName: string;
    temperature: string;
    reasoning: '' | 'low' | 'medium' | 'high';
}

const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);
const optionalInt = (text: string, min: number, max: number): number | undefined => {
    const value = Number(text);
    return text.trim() && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : undefined;
};

export function harnessCapabilityDraft(data: Record<string, unknown>): HarnessCapabilityDraft {
    const knowledge = objectOf(data.knowledge);
    const subagents = objectOf(data.subagents);
    const budget = objectOf(subagents.budget);
    const model = objectOf(data.model);
    const reasoning = str(model.reasoning);
    return {
        mcp: listOf(data.mcp).join('\n'),
        skills: listOf(data.skills).join('\n'),
        hasKnowledge: Boolean(data.knowledge),
        knowledgeSources: listOf(knowledge.sources).join('\n'),
        knowledgeQuery: str(knowledge.query),
        knowledgeMaxChars: String(num(knowledge.maxChars, 12_000)),
        hasSubagents: Boolean(data.subagents),
        subagentsEnabled: subagents.enabled !== false,
        subagentsMax: String(num(subagents.max, 0)),
        subagentRoles: listOf(subagents.roles).join('\n'),
        subagentMaxSteps: String(num(budget.maxSteps, 0)),
        subagentMaxMinutes: String(num(budget.maxMinutes, 0)),
        hasModel: Boolean(data.model),
        modelProvider: str(model.provider),
        modelName: str(model.model),
        temperature: model.temperature === undefined ? '' : String(model.temperature),
        reasoning: reasoning === 'low' || reasoning === 'medium' || reasoning === 'high' ? reasoning : '',
    };
}

/** The capability fields of a spec; a group the editor never turned on is omitted, so old documents stay unchanged. */
export function harnessCapabilityFields(draft: HarnessCapabilityDraft): Record<string, unknown> {
    const fields: Record<string, unknown> = {
        mcp: linesOf(draft.mcp),
        skills: linesOf(draft.skills),
    };
    if (draft.hasKnowledge) {
        fields.knowledge = {
            sources: linesOf(draft.knowledgeSources),
            query: draft.knowledgeQuery.trim(),
            maxChars: optionalInt(draft.knowledgeMaxChars, 1, 200_000) ?? 12_000,
        };
    }
    if (draft.hasSubagents) {
        const budget =
            optionalInt(draft.subagentMaxSteps, 0, 100_000) !== undefined || optionalInt(draft.subagentMaxMinutes, 0, 100_000) !== undefined
                ? {
                      maxSteps: optionalInt(draft.subagentMaxSteps, 0, 100_000) ?? 0,
                      maxMinutes: optionalInt(draft.subagentMaxMinutes, 0, 100_000) ?? 0,
                  }
                : undefined;
        fields.subagents = {
            enabled: draft.subagentsEnabled,
            max: optionalInt(draft.subagentsMax, 0, 50) ?? 0,
            roles: linesOf(draft.subagentRoles),
            ...(budget ? { budget } : {}),
        };
    }
    if (draft.hasModel) {
        const temperature = draft.temperature.trim() === '' ? undefined : Number(draft.temperature);
        fields.model = {
            ...(draft.modelProvider.trim() ? { provider: draft.modelProvider.trim() } : {}),
            ...(draft.modelName.trim() ? { model: draft.modelName.trim() } : {}),
            ...(temperature !== undefined && Number.isFinite(temperature) && temperature >= 0 && temperature <= 2 ? { temperature } : {}),
            ...(draft.reasoning ? { reasoning: draft.reasoning } : {}),
        };
    }
    return fields;
}

const set = <K extends keyof HarnessCapabilityDraft>(draft: HarnessCapabilityDraft, onChange: (next: HarnessCapabilityDraft) => void, key: K, value: HarnessCapabilityDraft[K]) =>
    onChange({ ...draft, [key]: value });

/** Tool approval rules as editable lines: `tool-glob | before|after|none`. */
export function approvalText(data: Record<string, unknown>): string {
    const tools = objectOf(data.tools);
    return (Array.isArray(tools.approval) ? tools.approval : [])
        .flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const rule = entry as Record<string, unknown>;
            const tool = str(rule.tool);
            if (!tool) return [];
            return [`${tool} | ${str(rule.mode, 'before')}`];
        })
        .join('\n');
}

export function parseApprovalRules(text: string): Array<{ tool: string; mode: 'none' | 'before' | 'after' }> {
    return linesOf(text).flatMap((line) => {
        const [tool = '', mode = 'before'] = line.split('|').map((part) => part.trim());
        if (!tool) return [];
        const normalized = mode === 'none' || mode === 'after' ? mode : 'before';
        return [{ tool, mode: normalized }];
    });
}

export function HarnessApprovalField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
    return (
        <Field label="Tool approval" hint="One rule per line: tool-glob | before, after or none. Before blocks the call until a person approves; after marks the result for review.">
            <Textarea value={value} rows={3} className="font-mono text-xs" spellCheck={false} placeholder="write_* | before" onChange={(event) => onChange(event.target.value)} />
        </Field>
    );
}

export function HarnessCapabilitiesFields({ draft, onChange }: { draft: HarnessCapabilityDraft; onChange: (next: HarnessCapabilityDraft) => void }) {
    return (
        <div className="grid gap-4 rounded-md border p-3">
            <p className="text-sm font-medium">Run capabilities</p>
            <Field label="MCP servers" hint="One server name per line. Blank means every enabled server; unknown or blocked names are reported on the job.">
                <Textarea value={draft.mcp} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => set(draft, onChange, 'mcp', event.target.value)} />
            </Field>
            <Field label="Skills" hint="One skill key per line. Blank injects every effective project skill.">
                <Textarea value={draft.skills} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => set(draft, onChange, 'skills', event.target.value)} />
            </Field>
            <SwitchField checked={draft.hasKnowledge} onChange={(value) => set(draft, onChange, 'hasKnowledge', value)} label="Inject knowledge" hint="Search the project's knowledge sources and add bounded excerpts to the prompt." />
            {draft.hasKnowledge ? (
                <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Sources" hint="One name or id per line; blank means every visible source.">
                        <Textarea value={draft.knowledgeSources} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => set(draft, onChange, 'knowledgeSources', event.target.value)} />
                    </Field>
                    <div className="grid gap-3">
                        <TextField label="Query" value={draft.knowledgeQuery} onChange={(value) => set(draft, onChange, 'knowledgeQuery', value)} hint="Blank uses the task." />
                        <TextField label="Max characters" type="number" value={draft.knowledgeMaxChars} onChange={(value) => set(draft, onChange, 'knowledgeMaxChars', value)} />
                    </div>
                </div>
            ) : null}
            <SwitchField checked={draft.hasSubagents} onChange={(value) => set(draft, onChange, 'hasSubagents', value)} label="Configure sub-agents" hint="Lower the repository's sub-agent cap, or turn spawning off for this harness." />
            {draft.hasSubagents ? (
                <div className="grid gap-3 sm:grid-cols-2">
                    <SwitchField checked={draft.subagentsEnabled} onChange={(value) => set(draft, onChange, 'subagentsEnabled', value)} label="Allow sub-agents" />
                    <TextField label="Max sub-agents" type="number" value={draft.subagentsMax} onChange={(value) => set(draft, onChange, 'subagentsMax', value)} hint="0 means none." />
                    <Field label="Roles" hint="One role per line; blank means the runtime default.">
                        <Textarea value={draft.subagentRoles} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => set(draft, onChange, 'subagentRoles', event.target.value)} />
                    </Field>
                    <div className="grid gap-3">
                        <TextField label="Max steps / sub-agent" type="number" value={draft.subagentMaxSteps} onChange={(value) => set(draft, onChange, 'subagentMaxSteps', value)} />
                        <TextField label="Max minutes / sub-agent" type="number" value={draft.subagentMaxMinutes} onChange={(value) => set(draft, onChange, 'subagentMaxMinutes', value)} />
                    </div>
                </div>
            ) : null}
            <SwitchField checked={draft.hasModel} onChange={(value) => set(draft, onChange, 'hasModel', value)} label="Route the model" hint="Apply a provider, model, temperature and reasoning level to this run." />
            {draft.hasModel ? (
                <div className="grid gap-3 sm:grid-cols-2">
                    <TextField label="Provider" value={draft.modelProvider} onChange={(value) => set(draft, onChange, 'modelProvider', value)} hint="A provider id, as the agent provider is stored." />
                    <TextField label="Model" value={draft.modelName} onChange={(value) => set(draft, onChange, 'modelName', value)} />
                    <TextField label="Temperature" type="number" value={draft.temperature} onChange={(value) => set(draft, onChange, 'temperature', value)} hint="Between 0 and 2." />
                    <SelectField
                        label="Reasoning"
                        value={draft.reasoning}
                        options={[
                            { value: 'low', label: 'Low' },
                            { value: 'medium', label: 'Medium' },
                            { value: 'high', label: 'High' },
                        ]}
                        placeholder="Provider default"
                        clearLabel="Provider default"
                        onChange={(value) => set(draft, onChange, 'reasoning', value)}
                    />
                </div>
            ) : null}
        </div>
    );
}
