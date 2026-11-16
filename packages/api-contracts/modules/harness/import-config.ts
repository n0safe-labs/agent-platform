import { harnessSpecSchema, type HarnessPhaseRole, type HarnessSpec, type HarnessSpecInput } from './spec';

export interface HarnessConfigFile {
    /** Path as the person sees it: `AGENTS.md`, `.cursor/rules/style.mdc`, `CLAUDE.md`... */
    path: string;
    content: string;
}

export interface HarnessConfigImportPreview {
    draft: HarnessSpec;
    sources: Array<{ path: string; kind: 'agents' | 'claude' | 'cursor' }>;
    warnings: string[];
}

const SOURCE_KINDS: Array<{ test: RegExp; kind: HarnessConfigImportPreview['sources'][number]['kind'] }> = [
    { test: /(^|\/)AGENTS\.md$/i, kind: 'agents' },
    { test: /(^|\/)CLAUDE\.md$/i, kind: 'claude' },
    { test: /(^|\/)\.cursor\/rules\/[^/]+\.(md|mdc)$/i, kind: 'cursor' },
];

const ROLE_BY_HEADING: Array<{ test: RegExp; role: HarnessPhaseRole; id: string }> = [
    { test: /plan|design|architecture/i, role: 'planner', id: 'plan' },
    { test: /implement|build|code|change/i, role: 'implementer', id: 'implement' },
    { test: /test|verify|check/i, role: 'verifier', id: 'verify' },
    { test: /review|audit/i, role: 'reviewer', id: 'review' },
];

const TOOL_HINTS: Array<{ test: RegExp; tools: string[] }> = [
    { test: /\b(read|inspect|look at)\b/i, tools: ['read_file', 'search'] },
    { test: /\b(edit|change|write|modify|implement|fix)\b/i, tools: ['read_file', 'replace_in_file', 'write_file'] },
    { test: /\b(test|verify|check|lint)\b/i, tools: ['run_tests'] },
];

const slug = (value: string): string =>
    value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'work';

function sections(content: string): Array<{ heading: string; body: string }> {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: Array<{ heading: string; body: string }> = [];
    let heading = '';
    let body: string[] = [];
    const flush = () => {
        const text = body.join('\n').trim();
        if (text) out.push({ heading, body: text });
    };
    for (const line of lines) {
        const match = /^#{1,3}\s+(.+?)\s*$/.exec(line);
        if (match) {
            flush();
            heading = match[1]!;
            body = [];
        } else {
            body.push(line);
        }
    }
    flush();
    return out;
}

/**
 * Parse AGENTS.md / CLAUDE.md / .cursor rules into a draft harness. Heuristic on purpose: the caller previews it,
 * edits it and saves it explicitly; this function never writes anything.
 */
export function importHarnessConfig(files: readonly HarnessConfigFile[], options: { id?: string; name?: string } = {}): HarnessConfigImportPreview {
    const warnings: string[] = [];
    const sources: HarnessConfigImportPreview['sources'] = [];
    const texts: string[] = [];
    for (const file of files) {
        const kind = SOURCE_KINDS.find((entry) => entry.test.test(file.path))?.kind;
        if (!kind) {
            warnings.push(`${file.path} is not an AGENTS.md, CLAUDE.md or .cursor/rules file; ignored`);
            continue;
        }
        if (!file.content.trim()) {
            warnings.push(`${file.path} is empty; ignored`);
            continue;
        }
        sources.push({ path: file.path, kind });
        texts.push(file.content);
    }
    if (texts.length === 0) throw new Error('No importable config file was provided');

    const instructions = texts.join('\n\n').trim();
    const found = sections(instructions);
    const phases: HarnessSpecInput['phases'] = [];
    const seen = new Set<string>();
    for (const section of found) {
        const match = ROLE_BY_HEADING.find((entry) => entry.test.test(section.heading));
        const id = match?.id ?? slug(section.heading);
        if (seen.has(id)) continue;
        seen.add(id);
        const tools = new Set<string>();
        for (const hint of TOOL_HINTS) if (hint.test.test(section.body)) hint.tools.forEach((tool) => tools.add(tool));
        phases.push({
            id,
            name: section.heading || id,
            role: match?.role ?? 'custom',
            prompt: section.body,
            ...(tools.size > 0 ? { tools: { allow: [...tools] } } : {}),
        });
    }
    if (phases.length === 0) {
        phases.push({ id: 'work', name: 'Work', role: 'implementer', prompt: instructions });
    }

    const allTools = new Set<string>();
    for (const hint of TOOL_HINTS) if (hint.test.test(instructions)) hint.tools.forEach((tool) => allTools.add(tool));

    const name = options.name?.trim() || sources[0]!.path.replace(/^.*\//, '').replace(/\.(md|mdc)$/i, '') || 'Imported harness';
    const draft = harnessSpecSchema.parse({
        id: options.id?.trim() || `imported-${slug(name)}`,
        name,
        version: '1.0.0',
        description: `Draft imported from ${sources.map((source) => source.path).join(', ')}`,
        phases,
        ...(allTools.size > 0 ? { tools: { allow: [...allTools] } } : {}),
        completion: { requirePhases: phases.map((phase) => phase.id!), criteria: ['The imported instructions are followed'] },
    });

    return { draft, sources, warnings };
}
