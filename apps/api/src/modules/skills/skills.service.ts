import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gte, or } from 'drizzle-orm';
import { agentJobEvents, agentJobs } from '@/config/drizzle/schema';
import { DatabaseService } from '@/core/database/database.service';
import { DocumentsService, type DocumentView } from '@/modules/documents/documents.service';
import { buildSkillIndex, searchSkillIndex, type SkillIndexEntry } from './skills.autocomplete';
import { summariseSkillUsage, type SkillUsageRow } from './skills.analytics';
import { evaluateSkillChecks, type SkillCheckResult } from './skills.evaluation';
import { generateSkillMarkdown, parseSkillMarkdown } from './skills.markdown';
import { resolveEffectiveSkills, type SkillBindingRecord } from './skills.resolve';
import {
    GLOBAL_SCOPE,
    SKILL_BINDING_KIND,
    SKILL_KIND,
    bindingView,
    skillView,
    type SkillBindingInput,
    type SkillBindingView,
    type SkillInput,
    type SkillRecord,
    type SkillResolution,
    type SkillSurface,
    type SkillView,
    type StoredSkill,
} from './skills.types';
import { cleanTestCase, parseBindingData, parseSkillData, normaliseBindingInput, normaliseSkillInput, validateBinding, validateSkill, SKILL_KEY_PATTERN } from './skills.validation';

const asData = (value: object): Record<string, unknown> => value as unknown as Record<string, unknown>;

/**
 * Skills registry on top of the versioned document store: skills are kind `skill`, per-project overrides and pins are kind
 * `skill-binding`. Nothing is cached, so another instance's writes are visible immediately.
 */
@Injectable()
export class SkillsService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly database?: DatabaseService,
    ) {}

    private assertScope(scope: string): string {
        const trimmed = scope.trim();
        if (!trimmed) throw new BadRequestException('A skill scope cannot be empty.');
        return trimmed;
    }

    private assertProjectScope(scope: string): string {
        const trimmed = this.assertScope(scope);
        if (trimmed === GLOBAL_SCOPE) throw new BadRequestException('A binding needs a project scope, not “global”.');
        return trimmed;
    }

    private assertKey(key: string): string {
        const trimmed = key.trim();
        if (!SKILL_KEY_PATTERN.test(trimmed)) throw new BadRequestException(`“${key}” is not a valid skill key (lowercase letters, digits, dot, dash or underscore).`);
        return trimmed;
    }

    private readSkill(document: DocumentView): { document: DocumentView; skill: StoredSkill } {
        const skill = parseSkillData(document.data);
        if (!skill) throw new BadRequestException(`The stored skill “${document.key}” is not a valid definition.`);
        return { document, skill };
    }

    private async current(scope: string, key: string): Promise<DocumentView> {
        return await this.documents.get(SKILL_KIND, scope, key);
    }

    /** Global skills, plus one project's own when a project scope is given. */
    async list(projectScope?: string): Promise<SkillView[]> {
        const scopes = projectScope && projectScope !== GLOBAL_SCOPE ? [GLOBAL_SCOPE, projectScope] : [GLOBAL_SCOPE];
        const documents = await Promise.all(scopes.map(async (scope) => await this.documents.list(SKILL_KIND, scope)));
        return documents.flat().flatMap((document) => {
            const skill = parseSkillData(document.data);
            return skill ? [skillView(document, skill)] : [];
        });
    }

    async get(scope: string, key: string, version?: number): Promise<SkillView> {
        const document = await this.documents.get(SKILL_KIND, this.assertScope(scope), this.assertKey(key), version);
        return skillView(document, this.readSkill(document).skill);
    }

    async versions(scope: string, key: string): Promise<SkillView[]> {
        const documents = await this.documents.versions(SKILL_KIND, this.assertScope(scope), this.assertKey(key));
        return documents.flatMap((document) => {
            const skill = parseSkillData(document.data);
            return skill ? [skillView(document, skill)] : [];
        });
    }

    async create(scope: string, key: string, input: SkillInput): Promise<SkillView> {
        const cleanScope = this.assertScope(scope);
        const cleanKey = this.assertKey(key);
        if ((await this.documents.versions(SKILL_KIND, cleanScope, cleanKey)).length) throw new ConflictException(`There is already a skill called “${cleanKey}” in ${cleanScope}.`);
        const skill = normaliseSkillInput(input);
        const errors = validateSkill(cleanKey, skill);
        if (errors.length) throw new BadRequestException(errors.join(' '));
        return skillView(await this.documents.put(SKILL_KIND, cleanScope, cleanKey, asData(skill)), skill);
    }

    /** Copies the current definition to another key, optionally in another scope. A taken target is refused. */
    async duplicate(scope: string, key: string, toKey: string, toScope?: string): Promise<SkillView> {
        const cleanScope = this.assertScope(scope);
        const source = this.readSkill(await this.current(cleanScope, this.assertKey(key))).skill;
        return await this.create(toScope ?? cleanScope, toKey, source);
    }

    async update(scope: string, key: string, patch: Partial<SkillInput>): Promise<SkillView> {
        const cleanScope = this.assertScope(scope);
        const cleanKey = this.assertKey(key);
        const current = this.readSkill(await this.current(cleanScope, cleanKey));
        const merged = normaliseSkillInput({
            name: patch.name ?? current.skill.name,
            description: patch.description ?? current.skill.description,
            instructions: patch.instructions ?? current.skill.instructions,
            enabled: patch.enabled ?? current.skill.enabled,
            tags: patch.tags ?? current.skill.tags,
            surfaces: patch.surfaces ?? current.skill.surfaces,
            dependencies: patch.dependencies ?? current.skill.dependencies,
            testCases: patch.testCases ?? current.skill.testCases,
        });
        const errors = validateSkill(cleanKey, merged);
        if (errors.length) throw new BadRequestException(errors.join(' '));
        return skillView(await this.documents.put(SKILL_KIND, cleanScope, cleanKey, asData(merged)), merged);
    }

    async remove(scope: string, key: string): Promise<number> {
        const cleanScope = this.assertScope(scope);
        const cleanKey = this.assertKey(key);
        const removed = await this.documents.remove(SKILL_KIND, cleanScope, cleanKey);
        if (!removed) throw new NotFoundException(`No skill “${cleanKey}” in ${cleanScope}.`);
        if (cleanScope !== GLOBAL_SCOPE) await this.documents.remove(SKILL_BINDING_KIND, cleanScope, cleanKey);
        return removed;
    }

    async listBindings(projectScope: string): Promise<SkillBindingView[]> {
        const scope = this.assertProjectScope(projectScope);
        return (await this.documents.list(SKILL_BINDING_KIND, scope)).map((document) => bindingView(document, parseBindingData(document.data)));
    }

    async getBinding(projectScope: string, key: string): Promise<SkillBindingView | null> {
        const scope = this.assertProjectScope(projectScope);
        const cleanKey = this.assertKey(key);
        const documents = await this.documents.versions(SKILL_BINDING_KIND, scope, cleanKey);
        const document = documents[0];
        return document ? bindingView(document, parseBindingData(document.data)) : null;
    }

    /** Creates or replaces a project binding: enable/disable and optionally pin an exact document version. */
    async bind(projectScope: string, key: string, input: SkillBindingInput = {}): Promise<SkillBindingView> {
        const scope = this.assertProjectScope(projectScope);
        const cleanKey = this.assertKey(key);
        const binding = normaliseBindingInput(input);
        const errors = validateBinding(cleanKey, binding);
        if (errors.length) throw new BadRequestException(errors.join(' '));
        if (!(await this.hasSkill(scope, cleanKey, binding.version ?? undefined))) {
            throw new NotFoundException(binding.version ? `No version ${binding.version} of skill “${cleanKey}” in ${scope} or global.` : `No skill “${cleanKey}” in ${scope} or global.`);
        }
        return bindingView(await this.documents.put(SKILL_BINDING_KIND, scope, cleanKey, asData(binding)), binding);
    }

    async unbind(projectScope: string, key: string): Promise<number> {
        const scope = this.assertProjectScope(projectScope);
        return await this.documents.remove(SKILL_BINDING_KIND, scope, this.assertKey(key));
    }

    /** Per-project on/off switch; keeps an existing pin and priority. */
    async setEnabled(projectScope: string, key: string, enabled: boolean): Promise<SkillBindingView> {
        const existing = await this.getBinding(projectScope, key);
        return await this.bind(projectScope, key, { version: existing?.version ?? null, enabled, priority: existing?.priority ?? 0 });
    }

    /** Effective skills with dependency closure, missing references and conflicts. */
    async resolve(projectScope: string): Promise<SkillResolution> {
        const scope = this.assertProjectScope(projectScope);
        const [records, bindings] = await Promise.all([this.loadRecords(scope), this.loadBindings(scope)]);
        return resolveEffectiveSkills({ projectScope: scope, records, bindings });
    }

    /** Ranked suggestions for a chat, job or workflow picker. */
    async autocomplete(projectScope: string, query = '', surface?: SkillSurface, limit?: number): Promise<SkillIndexEntry[]> {
        const scope = this.assertProjectScope(projectScope);
        const [records, bindings] = await Promise.all([this.loadRecords(scope), this.loadBindings(scope)]);
        return searchSkillIndex(buildSkillIndex(records, bindings), query, surface, limit);
    }

    /** Imports SKILL.md; on an existing skill the parsed front matter replaces the definition and local test cases survive. */
    async importMarkdown(scope: string, key: string, markdown: string): Promise<SkillView> {
        const cleanScope = this.assertScope(scope);
        const cleanKey = this.assertKey(key);
        const parsed = parseSkillMarkdown(markdown);
        if (parsed.errors.length || !parsed.skill) throw new BadRequestException(parsed.errors.join(' '));
        const existing = (await this.documents.versions(SKILL_KIND, cleanScope, cleanKey)).length > 0;
        return existing ? await this.update(cleanScope, cleanKey, parsed.skill) : await this.create(cleanScope, cleanKey, parsed.skill);
    }

    async exportMarkdown(scope: string, key: string, version?: number): Promise<string> {
        return generateSkillMarkdown(await this.get(scope, key, version));
    }

    /** Scores one pasted sample against every declared check of the skill's test cases. */
    async test(scope: string, key: string, sample: string): Promise<{ scope: string; key: string; documentVersion: number; passed: boolean; checks: Array<SkillCheckResult & { case: string }> }> {
        const document = await this.current(this.assertScope(scope), this.assertKey(key));
        const declared = Array.isArray(document.data.testCases) ? document.data.testCases.map(cleanTestCase) : [];
        const checks = declared.flatMap((test) => evaluateSkillChecks(test.expected, sample).checks.map((check) => ({ ...check, case: test.name })));
        return { scope: document.scope, key: document.key, documentVersion: document.version, passed: checks.length > 0 && checks.every((check) => check.passed), checks };
    }

    /** `agent.skills` events in the window, grouped by skill key. */
    async usage(projectScope?: string, days = 30): Promise<{ since: string; usage: SkillUsageRow[] }> {
        if (!this.database) throw new BadRequestException('Skill usage needs a database connection.');
        const since = new Date(Date.now() - days * 86_400_000);
        const scope = projectScope?.trim();
        const conditions = [eq(agentJobEvents.type, 'agent.skills'), gte(agentJobEvents.createdAt, since)];
        if (scope && scope !== GLOBAL_SCOPE) {
            const cut = scope.indexOf(':');
            const platform = cut > 0 ? scope.slice(0, cut) : '';
            const id = cut > 0 ? scope.slice(cut + 1) : scope;
            if (platform) conditions.push(eq(agentJobs.sourcePlugin, platform));
            const target = or(eq(agentJobs.sourceScope, id), eq(agentJobs.repositoryFullName, id));
            if (target) conditions.push(target);
        }
        // ponytail: reads the newest 20k prompt events; move the parsing into a SQL grouping if a window ever holds more.
        const rows = await this.database.db
            .select({ jobId: agentJobEvents.jobId, createdAt: agentJobEvents.createdAt, message: agentJobEvents.message, payload: agentJobEvents.payload, repository: agentJobs.repositoryFullName })
            .from(agentJobEvents)
            .innerJoin(agentJobs, eq(agentJobs.id, agentJobEvents.jobId))
            .where(and(...conditions))
            .orderBy(desc(agentJobEvents.createdAt))
            .limit(20_000);
        return { since: since.toISOString(), usage: summariseSkillUsage(rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))) };
    }

    private async hasSkill(projectScope: string, key: string, version?: number): Promise<boolean> {
        for (const scope of [projectScope, GLOBAL_SCOPE]) {
            const documents = await this.documents.versions(SKILL_KIND, scope, key);
            if (documents.some((document) => version === undefined || document.version === version)) return true;
        }
        return false;
    }

    private async loadBindings(projectScope: string): Promise<SkillBindingRecord[]> {
        const documents = await this.documents.list(SKILL_BINDING_KIND, projectScope);
        return documents.map((document) => ({ key: document.key, ...parseBindingData(document.data) }));
    }

    /**
     * Reads every version of every relevant skill so pinned versions can be selected. Registry sizes are small; the whole
     * graph is loaded per call rather than cached, which keeps multi-instance coherence.
     */
    private async loadRecords(projectScope: string): Promise<SkillRecord[]> {
        const scopes = projectScope === GLOBAL_SCOPE ? [GLOBAL_SCOPE] : [GLOBAL_SCOPE, projectScope];
        const [current, bindings] = await Promise.all([Promise.all(scopes.map(async (scope) => await this.documents.list(SKILL_KIND, scope))), this.documents.list(SKILL_BINDING_KIND, projectScope)]);
        const pending = [...new Set([...current.flat().map((document) => document.key), ...bindings.map((binding) => binding.key)])];
        const seen = new Set<string>();
        const records: SkillRecord[] = [];
        for (let index = 0; index < pending.length; index++) {
            const key = pending[index]!;
            if (seen.has(key)) continue;
            seen.add(key);
            for (const scope of scopes) {
                for (const document of await this.documents.versions(SKILL_KIND, scope, key)) {
                    const skill = parseSkillData(document.data);
                    if (!skill) continue;
                    records.push({ key, scope, version: document.version, skill });
                    for (const dependency of skill.dependencies) if (dependency.type === 'skill' && !seen.has(dependency.key)) pending.push(dependency.key);
                }
            }
        }
        return records;
    }
}
