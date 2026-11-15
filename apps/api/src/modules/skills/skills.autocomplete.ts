import { selectSkill, type SkillBindingRecord } from './skills.resolve';
import type { SkillRecord, SkillSurface } from './skills.types';

export interface SkillIndexEntry {
    key: string;
    name: string;
    description: string;
    scope: string;
    version: number;
    tags: string[];
    surfaces: SkillSurface[];
}

/** One enabled entry per skill key, project definitions overriding global ones, honouring binding pins. */
export function buildSkillIndex(records: readonly SkillRecord[], bindings: readonly SkillBindingRecord[]): SkillIndexEntry[] {
    const byKey = new Map(bindings.map((binding) => [binding.key, binding]));
    const keys = [...new Set(records.map((record) => record.key))].sort();
    const entries: SkillIndexEntry[] = [];
    for (const key of keys) {
        const binding = byKey.get(key);
        if (binding && !binding.enabled) continue;
        const record = selectSkill(records, key, binding?.version ?? null);
        if (!record || !record.skill.enabled) continue;
        entries.push({
            key,
            name: record.skill.name,
            description: record.skill.description,
            scope: record.scope,
            version: record.version,
            tags: record.skill.tags,
            surfaces: record.skill.surfaces,
        });
    }
    return entries;
}

const score = (entry: SkillIndexEntry, query: string): number => {
    const key = entry.key.toLowerCase();
    const name = entry.name.toLowerCase();
    const tags = entry.tags.map((tag) => tag.toLowerCase());
    if (key === query) return 100;
    if (name === query) return 90;
    if (key.startsWith(query)) return 70;
    if (name.startsWith(query)) return 60;
    if (tags.includes(query)) return 50;
    if (key.includes(query)) return 40;
    if (name.includes(query)) return 30;
    if (tags.some((tag) => tag.includes(query))) return 20;
    if (entry.description.toLowerCase().includes(query)) return 10;
    return 0;
};

/** Ranked suggestions for a chat, job or workflow picker. An empty query lists the first entries alphabetically. */
export function searchSkillIndex(entries: readonly SkillIndexEntry[], query: string, surface?: SkillSurface, limit = 8): SkillIndexEntry[] {
    const needle = query.trim().toLowerCase();
    const available = entries.filter((entry) => !surface || entry.surfaces.includes(surface));
    if (!needle) return available.slice(0, Math.max(0, Math.min(limit, 50)));
    return available
        .map((entry) => ({ entry, rank: score(entry, needle) }))
        .filter((candidate) => candidate.rank > 0)
        .sort((left, right) => right.rank - left.rank || left.entry.key.localeCompare(right.entry.key))
        .slice(0, Math.max(0, Math.min(limit, 50)))
        .map((candidate) => candidate.entry);
}
