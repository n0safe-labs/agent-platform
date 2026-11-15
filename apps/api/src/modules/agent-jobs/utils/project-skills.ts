import type { ResolvedSkill } from '@/modules/skills/skills.types';

/** Bounded prompt block: the skills' own instructions, dependencies already in order. */
export function renderProjectSkills(skills: readonly ResolvedSkill[], limit = 16_000): string {
    if (!skills.length) return '';
    const parts = ['# Project skills', 'The team registered these playbooks for this project. Apply the ones that match the task.'];
    for (const skill of skills) {
        const body = skill.instructions.trim();
        if (!body) continue;
        parts.push(`## ${skill.name || skill.key} (${skill.key}@${skill.version})\n${skill.description ? `${skill.description}\n` : ''}${body}`);
    }
    if (parts.length === 2) return '';
    const text = parts.join('\n\n');
    return text.length > limit ? `${text.slice(0, limit)}\n\n[… skills cut at ${limit} characters …]` : text;
}
