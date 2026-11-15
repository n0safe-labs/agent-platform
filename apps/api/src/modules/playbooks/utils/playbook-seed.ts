import type { AgentPlaybookRow, NewAgentPlaybookRow } from '@/config/drizzle/schema';
import { BUILTIN_PLAYBOOKS, BUILTIN_VERSION, type BuiltinPlaybook } from './builtin-playbooks';

export type SeedAction = { kind: 'insert'; values: NewAgentPlaybookRow } | { kind: 'update'; slug: string; values: Partial<NewAgentPlaybookRow> };

const shipped = (playbook: BuiltinPlaybook, version: number) => ({
    name: playbook.name,
    description: playbook.description,
    category: playbook.category,
    icon: playbook.icon,
    mode: playbook.mode,
    instruction: playbook.instruction,
    variables: playbook.variables,
    targetVariable: playbook.targetVariable,
    environmentVariable: playbook.environmentVariable,
    version,
});

/**
 * What to do so the built-ins exist and are current: insert the missing ones, refresh built-ins stored with an older version,
 * and never touch a row with the same slug that is not a built-in (a person's own playbook) or an up-to-date built-in. Running
 * it again after applying the result gives no actions.
 */
export function planSeed(existing: ReadonlyArray<Pick<AgentPlaybookRow, 'slug' | 'builtin' | 'version'>>, playbooks: readonly BuiltinPlaybook[] = BUILTIN_PLAYBOOKS, version = BUILTIN_VERSION): SeedAction[] {
    const bySlug = new Map(existing.map((row) => [row.slug, row]));
    const actions: SeedAction[] = [];
    for (const playbook of playbooks) {
        const row = bySlug.get(playbook.slug);
        if (!row) actions.push({ kind: 'insert', values: { slug: playbook.slug, ...shipped(playbook, version), scope: 'global', builtin: true, enabled: true, createdBy: 'system' } });
        else if (row.builtin && row.version < version) actions.push({ kind: 'update', slug: playbook.slug, values: { ...shipped(playbook, version), updatedAt: new Date() } });
    }
    return actions;
}
