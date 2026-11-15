import { SKILL_SURFACES, type SkillBindingInput, type SkillDependency, type SkillInput, type SkillSurface, type SkillTestCase, type StoredSkill, type StoredSkillBinding } from './skills.types';

export const SKILL_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const isText = (value: unknown, max = 2000): value is string => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const isPositiveVersion = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;
const unique = (values: readonly string[]): string[] => [...new Set(values)];

const cleanList = (values: unknown): string[] =>
    Array.isArray(values) ? unique(values.filter((value): value is string => typeof value === 'string').map((value) => value.trim()).filter(Boolean)) : [];

const cleanDependency = (value: unknown): SkillDependency | null => {
    if (!value || typeof value !== 'object') return null;
    const dependency = value as Record<string, unknown>;
    if (dependency.type === 'skill' && typeof dependency.key === 'string' && dependency.key.trim()) {
        return { type: 'skill', key: dependency.key.trim(), ...(isPositiveVersion(dependency.version) ? { version: dependency.version } : {}) };
    }
    if ((dependency.type === 'tool' || dependency.type === 'capability') && typeof dependency.name === 'string' && dependency.name.trim()) {
        return { type: dependency.type, name: dependency.name.trim() };
    }
    return null;
};

const cleanChecks = (value: unknown): SkillTestCase['expected'] | null => {
    if (!value || typeof value !== 'object') return null;
    const checks = value as Record<string, unknown>;
    const expected: SkillTestCase['expected'] = {};
    for (const field of ['contains', 'notContains', 'patterns'] as const) {
        const list = cleanList(checks[field]);
        if (list.length) expected[field] = list;
    }
    return Object.keys(expected).length ? expected : null;
};

export const cleanTestCase = (value: unknown): SkillTestCase => {
    const test = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    return {
        name: typeof test.name === 'string' ? test.name.trim() : '',
        task: typeof test.task === 'string' ? test.task.trim() : '',
        expected: cleanChecks(test.expected) ?? {},
    };
};

/** Fills defaults and trims. The result still needs `validateSkill`. */
export function normaliseSkillInput(input: SkillInput): StoredSkill {
    return {
        name: typeof input.name === 'string' ? input.name.trim() : '',
        description: typeof input.description === 'string' ? input.description.trim() : '',
        instructions: typeof input.instructions === 'string' ? input.instructions.trim() : '',
        enabled: input.enabled ?? true,
        tags: cleanList(input.tags),
        surfaces: (Array.isArray(input.surfaces) ? unique(input.surfaces) : [...SKILL_SURFACES]).filter((surface): surface is SkillSurface => SKILL_SURFACES.includes(surface as SkillSurface)),
        dependencies: (Array.isArray(input.dependencies) ? input.dependencies : []).map(cleanDependency).filter((dependency): dependency is SkillDependency => dependency !== null),
        testCases: (Array.isArray(input.testCases) ? input.testCases : []).map(cleanTestCase),
    };
}

/** Every reason a skill cannot be saved. Empty means valid. */
export function validateSkill(key: string, skill: StoredSkill): string[] {
    const errors: string[] = [];
    if (!SKILL_KEY_PATTERN.test(key)) errors.push(`“${key}” is not a valid skill key (lowercase letters, digits, dot, dash or underscore).`);
    if (!isText(skill.name, 100)) errors.push('The skill needs a name of at most 100 characters.');
    if (!isText(skill.description, 500)) errors.push('The skill needs a description of at most 500 characters.');
    if (!isText(skill.instructions, 200_000)) errors.push('The skill needs instructions.');
    if (typeof skill.enabled !== 'boolean') errors.push('“enabled” must be a boolean.');
    if (skill.tags.length > 20) errors.push('A skill may have at most 20 tags.');
    if (skill.tags.some((tag) => tag.length > 40)) errors.push('Tags are limited to 40 characters.');
    if (!skill.surfaces.length) errors.push('A skill needs at least one surface: chat, job or workflow.');

    const dependencies = new Set<string>();
    for (const dependency of skill.dependencies) {
        const label = dependency.type === 'skill' ? `skill:${dependency.key}` : `${dependency.type}:${dependency.name}`;
        if (dependencies.has(label)) {
            errors.push(`The dependency “${label}” is declared twice.`);
            continue;
        }
        dependencies.add(label);
        if (dependency.type === 'skill') {
            if (!SKILL_KEY_PATTERN.test(dependency.key)) errors.push(`“${dependency.key}” is not a valid skill dependency key.`);
            if (dependency.key === key) errors.push('A skill cannot depend on itself.');
            if (dependency.version !== undefined && !isPositiveVersion(dependency.version)) errors.push(`The pinned version of “${dependency.key}” must be a positive integer.`);
        } else if (dependency.name.length > 100) {
            errors.push(`The ${dependency.type} dependency is limited to 100 characters.`);
        }
    }

    const testNames = new Set<string>();
    for (const test of skill.testCases) {
        if (testNames.has(test.name)) errors.push(`The test case “${test.name}” is declared twice.`);
        testNames.add(test.name);
        if (!test.task.trim()) errors.push(`The test case “${test.name}” needs a sample task.`);
        if (!test.expected.contains?.length && !test.expected.notContains?.length && !test.expected.patterns?.length) errors.push(`The test case “${test.name}” needs at least one expected check.`);
        for (const pattern of test.expected.patterns ?? []) {
            try {
                new RegExp(pattern, 'i');
            } catch {
                errors.push(`The test case “${test.name}” has an invalid pattern “${pattern}”.`);
            }
        }
    }
    return errors;
}

export function normaliseBindingInput(input: SkillBindingInput): StoredSkillBinding {
    return {
        version: typeof input.version === 'number' ? input.version : null,
        enabled: input.enabled ?? true,
        priority: typeof input.priority === 'number' && Number.isFinite(input.priority) ? Math.trunc(input.priority) : 0,
    };
}

export function validateBinding(key: string, binding: StoredSkillBinding): string[] {
    const errors: string[] = [];
    if (!SKILL_KEY_PATTERN.test(key)) errors.push(`“${key}” is not a valid skill key.`);
    if (binding.version !== null && !isPositiveVersion(binding.version)) errors.push('The pinned version must be a positive integer or null.');
    if (typeof binding.enabled !== 'boolean') errors.push('“enabled” must be a boolean.');
    if (!Number.isInteger(binding.priority)) errors.push('“priority” must be an integer.');
    return errors;
}

/** Tolerant read of stored JSON; null when the row cannot be a skill at all. */
export function parseSkillData(data: Record<string, unknown>): StoredSkill | null {
    if (typeof data.name !== 'string' || typeof data.instructions !== 'string') return null;
    const skill = normaliseSkillInput({
        name: data.name,
        description: typeof data.description === 'string' ? data.description : '',
        instructions: data.instructions,
        enabled: typeof data.enabled === 'boolean' ? data.enabled : true,
        tags: cleanList(data.tags),
        surfaces: Array.isArray(data.surfaces) ? (data.surfaces as SkillSurface[]) : undefined,
        dependencies: Array.isArray(data.dependencies) ? (data.dependencies as SkillInput['dependencies']) : [],
        testCases: Array.isArray(data.testCases) ? (data.testCases as SkillInput['testCases']) : [],
    });
    return skill.name && skill.description && skill.instructions ? skill : null;
}

export function parseBindingData(data: Record<string, unknown>): StoredSkillBinding {
    return normaliseBindingInput({
        version: isPositiveVersion(data.version) ? data.version : null,
        enabled: typeof data.enabled === 'boolean' ? data.enabled : true,
        priority: typeof data.priority === 'number' ? data.priority : 0,
    });
}
