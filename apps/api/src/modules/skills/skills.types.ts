import type { DocumentView } from '@/modules/documents/documents.service';

/** Kinds and scopes of the registry. Documents are versioned by DocumentsService. */
export const SKILL_KIND = 'skill';
export const SKILL_BINDING_KIND = 'skill-binding';
export const GLOBAL_SCOPE = 'global';

export type SkillSurface = 'chat' | 'job' | 'workflow';
export const SKILL_SURFACES: readonly SkillSurface[] = ['chat', 'job', 'workflow'];

export type SkillDependency =
    | { type: 'skill'; key: string; version?: number }
    | { type: 'tool'; name: string }
    | { type: 'capability'; name: string };

export interface SkillExpectedChecks {
    contains?: string[];
    notContains?: string[];
    /** JavaScript regular expressions, compiled case-insensitively. */
    patterns?: string[];
}

export interface SkillTestCase {
    name: string;
    /** The sample task given to the skill. */
    task: string;
    expected: SkillExpectedChecks;
}

/** The JSON body stored under kind `skill`. The document row owns scope, key and version. */
export interface SkillInput {
    name: string;
    description: string;
    instructions: string;
    enabled?: boolean;
    tags?: string[];
    surfaces?: SkillSurface[];
    dependencies?: SkillDependency[];
    testCases?: SkillTestCase[];
}

export interface StoredSkill {
    name: string;
    description: string;
    instructions: string;
    enabled: boolean;
    tags: string[];
    surfaces: SkillSurface[];
    dependencies: SkillDependency[];
    testCases: SkillTestCase[];
}

/** The JSON body stored under kind `skill-binding`, scoped to a project. */
export interface SkillBindingInput {
    /** Pin an exact document version; omitted/null follows the latest definition. */
    version?: number | null;
    enabled?: boolean;
    /** Lower values come first in effective resolution. */
    priority?: number;
}

export interface StoredSkillBinding {
    version: number | null;
    enabled: boolean;
    priority: number;
}

export interface SkillView extends StoredSkill {
    scope: string;
    key: string;
    documentVersion: number;
    createdBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface SkillBindingView extends StoredSkillBinding {
    scope: string;
    key: string;
    documentVersion: number;
    createdBy: string | null;
    updatedAt: string;
}

/** One skill definition at one document version, used by the pure resolver and index. */
export interface SkillRecord {
    key: string;
    scope: string;
    version: number;
    skill: StoredSkill;
}

export interface ResolvedSkill {
    key: string;
    scope: string;
    version: number;
    name: string;
    description: string;
    instructions: string;
    tags: string[];
    surfaces: SkillSurface[];
    dependencies: SkillDependency[];
}

export interface SkillConflict {
    type: 'version' | 'disabled' | 'cycle';
    key: string;
    message: string;
}

export interface SkillResolution {
    /** Dependencies first. */
    skills: ResolvedSkill[];
    conflicts: SkillConflict[];
    missing: string[];
}

export const skillView = (document: DocumentView, skill: StoredSkill): SkillView => ({
    ...skill,
    scope: document.scope,
    key: document.key,
    documentVersion: document.version,
    createdBy: document.createdBy,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
});

export const bindingView = (document: DocumentView, binding: StoredSkillBinding): SkillBindingView => ({
    ...binding,
    scope: document.scope,
    key: document.key,
    documentVersion: document.version,
    createdBy: document.createdBy,
    updatedAt: document.updatedAt,
});
