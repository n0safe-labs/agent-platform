import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { skillsContract } from '@agent-platform/api-contracts';
import { SkillsService } from './skills.service';
import type { SkillBindingInput, SkillInput } from './skills.types';

/** The skills registry from the dashboard: definitions, project bindings, resolution and SKILL.md. */
@Controller()
export class SkillsController {
    constructor(private readonly skills: SkillsService) {}

    @Implement(skillsContract.list)
    list() {
        return implement(skillsContract.list).handler(async ({ input }) => ({ skills: await this.skills.list(input.projectScope) }));
    }

    @Implement(skillsContract.get)
    get() {
        return implement(skillsContract.get).handler(async ({ input }) => ({ skill: await this.skills.get(input.scope, input.key, input.version) }));
    }

    @Implement(skillsContract.versions)
    versions() {
        return implement(skillsContract.versions).handler(async ({ input }) => ({ versions: await this.skills.versions(input.scope, input.key) }));
    }

    @Implement(skillsContract.create)
    create() {
        return implement(skillsContract.create).handler(async ({ input }) => ({ skill: await this.skills.create(input.scope, input.key, input.skill as SkillInput) }));
    }

    @Implement(skillsContract.duplicate)
    duplicate() {
        return implement(skillsContract.duplicate).handler(async ({ input }) => ({
            skill: await this.skills.duplicate(input.scope, input.key, input.toKey, input.toScope),
        }));
    }

    @Implement(skillsContract.update)
    update() {
        return implement(skillsContract.update).handler(async ({ input }) => ({ skill: await this.skills.update(input.scope, input.key, input.patch as Partial<SkillInput>) }));
    }

    @Implement(skillsContract.remove)
    remove() {
        return implement(skillsContract.remove).handler(async ({ input }) => ({ removed: await this.skills.remove(input.scope, input.key) }));
    }

    @Implement(skillsContract.bindings)
    bindings() {
        return implement(skillsContract.bindings).handler(async ({ input }) => ({ bindings: await this.skills.listBindings(input.projectScope) }));
    }

    @Implement(skillsContract.bind)
    bind() {
        return implement(skillsContract.bind).handler(async ({ input }) => ({
            binding: await this.skills.bind(input.projectScope, input.key, input.binding as SkillBindingInput),
        }));
    }

    @Implement(skillsContract.unbind)
    unbind() {
        return implement(skillsContract.unbind).handler(async ({ input }) => ({ removed: await this.skills.unbind(input.projectScope, input.key) }));
    }

    @Implement(skillsContract.resolve)
    resolve() {
        return implement(skillsContract.resolve).handler(async ({ input }) => ({ resolution: await this.skills.resolve(input.projectScope) }));
    }

    @Implement(skillsContract.autocomplete)
    autocomplete() {
        return implement(skillsContract.autocomplete).handler(async ({ input }) => ({
            skills: await this.skills.autocomplete(input.projectScope, input.query ?? '', input.surface, input.limit),
        }));
    }

    @Implement(skillsContract.importMarkdown)
    importMarkdown() {
        return implement(skillsContract.importMarkdown).handler(async ({ input }) => ({ skill: await this.skills.importMarkdown(input.scope, input.key, input.markdown) }));
    }

    @Implement(skillsContract.exportMarkdown)
    exportMarkdown() {
        return implement(skillsContract.exportMarkdown).handler(async ({ input }) => ({
            markdown: await this.skills.exportMarkdown(input.scope, input.key, input.version),
        }));
    }

    @Implement(skillsContract.test)
    test() {
        return implement(skillsContract.test).handler(async ({ input }) => ({ result: await this.skills.test(input.scope, input.key, input.sample) }));
    }

    @Implement(skillsContract.usage)
    usage() {
        return implement(skillsContract.usage).handler(async ({ input }) => await this.skills.usage(input.projectScope, input.days));
    }
}
