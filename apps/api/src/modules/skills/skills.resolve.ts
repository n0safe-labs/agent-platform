import type { ResolvedSkill, SkillConflict, SkillRecord, SkillResolution, StoredSkillBinding } from './skills.types';
import { GLOBAL_SCOPE } from './skills.types';

export interface SkillBindingRecord extends StoredSkillBinding {
    key: string;
}

export interface ResolutionInput {
    projectScope: string;
    records: SkillRecord[];
    bindings: SkillBindingRecord[];
}

/**
 * Chooses one definition for a key. A pin wins; otherwise the project definition wins over the global one, and the highest
 * document version wins within a scope.
 */
export function selectSkill(records: readonly SkillRecord[], key: string, pin?: number | null): SkillRecord | null {
    let candidates = records.filter((record) => record.key === key);
    if (pin !== undefined && pin !== null) candidates = candidates.filter((record) => record.version === pin);
    if (!candidates.length) return null;
    const scoped = candidates.filter((record) => record.scope !== GLOBAL_SCOPE);
    const pool = scoped.length ? scoped : candidates;
    return pool.reduce((best, record) => (record.version > best.version ? record : best));
}

const dependencyLabel = (key: string, version?: number | null): string => `skill:${key}${version ? `@${version}` : ''}`;

/** Effective skills for a project: project overrides global, bindings enable/disable and pin, then dependencies close. */
export function resolveEffectiveSkills(input: ResolutionInput): SkillResolution {
    const bindings = new Map(input.bindings.map((binding) => [binding.key, binding]));
    const selected = new Map<string, SkillRecord>();
    const visiting = new Set<string>();
    const done = new Set<string>();
    const ordered: SkillRecord[] = [];
    const conflicts: SkillConflict[] = [];
    const missing = new Set<string>();
    const reported = new Set<string>();

    const conflict = (type: SkillConflict['type'], key: string, message: string): void => {
        const id = `${type}:${key}:${message}`;
        if (reported.has(id)) return;
        reported.add(id);
        conflicts.push({ type, key, message });
    };

    const visit = (record: SkillRecord, trail: readonly string[]): void => {
        if (visiting.has(record.key)) {
            conflict('cycle', record.key, `Dependency cycle: ${[...trail, record.key].join(' → ')}.`);
            return;
        }
        if (done.has(record.key)) {
            const chosen = selected.get(record.key);
            if (chosen && chosen.version !== record.version) conflict('version', record.key, `“${record.key}” is required at versions ${chosen.version} and ${record.version}.`);
            return;
        }
        selected.set(record.key, record);
        visiting.add(record.key);

        for (const dependency of record.skill.dependencies) {
            if (dependency.type !== 'skill') continue;
            const binding = bindings.get(dependency.key);
            if (binding && !binding.enabled) {
                conflict('disabled', dependency.key, `“${record.key}” needs “${dependency.key}”, which is disabled in ${input.projectScope}.`);
                continue;
            }
            if (dependency.version && binding?.version && dependency.version !== binding.version) {
                conflict('version', dependency.key, `“${record.key}” needs “${dependency.key}”@${dependency.version}, but the project pins version ${binding.version}.`);
            }
            const pin = dependency.version ?? binding?.version ?? null;
            const needed = selectSkill(input.records, dependency.key, pin);
            if (!needed) {
                missing.add(dependencyLabel(dependency.key, pin));
                continue;
            }
            if (!needed.skill.enabled) {
                conflict('disabled', dependency.key, `“${record.key}” needs “${dependency.key}”, which is turned off.`);
                continue;
            }
            visit(needed, [...trail, record.key]);
        }

        visiting.delete(record.key);
        done.add(record.key);
        ordered.push(record);
    };

    const roots = [...new Set(input.records.map((record) => record.key))].sort();
    const priority = (key: string): number => bindings.get(key)?.priority ?? 0;
    roots.sort((left, right) => priority(left) - priority(right) || left.localeCompare(right));

    for (const key of roots) {
        const binding = bindings.get(key);
        if (binding && !binding.enabled) continue;
        const record = selectSkill(input.records, key, binding?.version ?? null);
        if (!record) {
            missing.add(dependencyLabel(key, binding?.version ?? null));
            continue;
        }
        if (!record.skill.enabled) continue;
        visit(record, []);
    }

    const skills: ResolvedSkill[] = ordered.map((record) => ({
        key: record.key,
        scope: record.scope,
        version: record.version,
        name: record.skill.name,
        description: record.skill.description,
        instructions: record.skill.instructions,
        tags: record.skill.tags,
        surfaces: record.skill.surfaces,
        dependencies: record.skill.dependencies,
    }));

    return { skills, conflicts, missing: [...missing].sort() };
}
