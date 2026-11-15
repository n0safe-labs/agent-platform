import { SKILL_SURFACES, type SkillDependency, type SkillInput, type SkillSurface, type StoredSkill } from './skills.types';

const SURFACE_LABEL = new Set<string>(SKILL_SURFACES);

const unquote = (value: string): string => {
    const trimmed = value.trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        try {
            return trimmed.startsWith('"') ? (JSON.parse(trimmed) as string) : trimmed.slice(1, -1);
        } catch {
            return trimmed.slice(1, -1);
        }
    }
    return trimmed;
};

const inlineList = (value: string): string[] => {
    const trimmed = value.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return [];
    return trimmed
        .slice(1, -1)
        .split(',')
        .map(unquote)
        .filter(Boolean);
};

/** A deliberately small YAML subset: scalars, inline lists and `- item` lists. */
function readFrontMatter(lines: string[]): Record<string, string | string[]> {
    const fields: Record<string, string | string[]> = {};
    let current: string | null = null;
    for (const line of lines) {
        if (!line.trim() || line.trim().startsWith('#')) continue;
        const item = line.match(/^\s*-\s+(.*)$/);
        if (item && current) {
            const existing = fields[current];
            const list = Array.isArray(existing) ? existing : existing ? [existing] : [];
            list.push(unquote(item[1]!));
            fields[current] = list;
            continue;
        }
        const pair = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
        if (!pair) continue;
        current = pair[1]!;
        const value = pair[2]!.trim();
        fields[current] = value ? (value.startsWith('[') ? inlineList(value) : unquote(value)) : [];
    }
    return fields;
}

const stringField = (fields: Record<string, string | string[]>, key: string): string => {
    const value = fields[key];
    return typeof value === 'string' ? value : Array.isArray(value) ? value.join(' ') : '';
};

const listField = (fields: Record<string, string | string[]>, key: string): string[] => {
    const value = fields[key];
    if (Array.isArray(value)) return value;
    return value ? [value] : [];
};

const dependency = (text: string): SkillDependency | null => {
    const match = text.match(/^(skill|tool|capability)\s*:\s*(.+)$/);
    if (!match) return null;
    const raw = match[2]!.trim();
    if (match[1] === 'skill') {
        const version = raw.match(/^(.*)@(\d+)$/);
        return version ? { type: 'skill', key: version[1]!.trim(), version: Number(version[2]) } : { type: 'skill', key: raw };
    }
    return match[1] === 'tool' ? { type: 'tool', name: raw } : { type: 'capability', name: raw };
};

export const dependencyLabel = (dependency: SkillDependency): string =>
    dependency.type === 'skill' ? `skill:${dependency.key}${dependency.version ? `@${dependency.version}` : ''}` : `${dependency.type}:${dependency.name}`;

/** Parses a SKILL.md: YAML front matter plus the instruction body. `skill` is null when parsing found no usable draft. */
export function parseSkillMarkdown(markdown: string): { skill: SkillInput | null; errors: string[] } {
    const errors: string[] = [];
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    if (lines[0]?.trim() !== '---') return { skill: null, errors: ['SKILL.md must start with a “---” front matter block.'] };
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (end === -1) return { skill: null, errors: ['The SKILL.md front matter is not closed with “---”.'] };

    const fields = readFrontMatter(lines.slice(1, end));
    const body = lines.slice(end + 1).join('\n').trim();
    const name = stringField(fields, 'name');
    const description = stringField(fields, 'description');
    if (!name) errors.push('The front matter needs a name.');
    if (!description) errors.push('The front matter needs a description.');
    if (!body) errors.push('The SKILL.md needs instructions after the front matter.');

    const enabledText = stringField(fields, 'enabled').toLowerCase();
    if (enabledText && enabledText !== 'true' && enabledText !== 'false') errors.push('“enabled” must be true or false.');

    const surfaces = listField(fields, 'surfaces').map((surface) => surface.trim()).filter(Boolean);
    const badSurface = surfaces.find((surface) => !SURFACE_LABEL.has(surface));
    if (badSurface) errors.push(`Unknown surface “${badSurface}”; use chat, job or workflow.`);

    const dependencies: SkillDependency[] = [];
    for (const text of listField(fields, 'dependencies')) {
        const parsed = dependency(text);
        if (!parsed) errors.push(`Unknown dependency “${text}”; use skill:<key>, tool:<name> or capability:<name>.`);
        else dependencies.push(parsed);
    }
    const allowedTools = stringField(fields, 'allowed-tools');
    if (allowedTools) {
        for (const tool of allowedTools.split(/[,\s]+/).filter(Boolean)) dependencies.push({ type: 'tool', name: tool });
    }

    const skill: SkillInput = {
        name,
        description,
        instructions: body,
        enabled: enabledText ? enabledText === 'true' : true,
        tags: listField(fields, 'tags').map((tag) => tag.trim()).filter(Boolean),
        surfaces: surfaces.length ? (surfaces as SkillSurface[]) : [...SKILL_SURFACES],
        dependencies,
    };
    return { skill: errors.length ? null : skill, errors };
}

const yamlScalar = (value: string): string => (/^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/.test(value) ? value : JSON.stringify(value));
const yamlList = (values: readonly string[]): string => `[${values.map(yamlScalar).join(', ')}]`;

/** Deterministic SKILL.md output. Test cases stay in the JSON document; they are not front matter. */
export function generateSkillMarkdown(skill: StoredSkill): string {
    const lines = ['---', `name: ${yamlScalar(skill.name)}`, `description: ${yamlScalar(skill.description)}`, `enabled: ${skill.enabled}`];
    if (skill.tags.length) lines.push(`tags: ${yamlList(skill.tags)}`);
    if (skill.surfaces.length) lines.push(`surfaces: ${yamlList(skill.surfaces)}`);
    if (skill.dependencies.length) {
        lines.push('dependencies:');
        for (const dependency of skill.dependencies) lines.push(`  - ${dependencyLabel(dependency)}`);
    }
    lines.push('---', '', skill.instructions, '');
    return lines.join('\n');
}
