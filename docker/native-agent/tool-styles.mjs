// Tool styles: the same tools under the names and argument spellings a model already knows from another agent.
// A model trained on Claude Code's `Read`/`Edit`/`Bash`, OpenCode's `read`/`edit`/`bash` or the VS Code agent's
// `read_file`/`replace_string_in_file`/`run_in_terminal` uses them more reliably than a vocabulary it has not seen.
// Only the names change here: every call is mapped back to the platform's own tools, which enforce the confinement.

/** internal tool -> { name, args: internal argument -> the style's spelling } */
export const STYLES = {
    native: {},
    claude: {
        list_files: { name: 'LS' },
        read_file: { name: 'Read', args: { path: 'file_path' } },
        write_file: { name: 'Write', args: { path: 'file_path' } },
        replace_in_file: { name: 'Edit', args: { path: 'file_path', old_text: 'old_string', new_text: 'new_string' } },
        search: { name: 'Grep' },
        find_files: { name: 'Glob' },
        run_command: { name: 'Bash' },
        todo_write: { name: 'TodoWrite' },
    },
    opencode: {
        list_files: { name: 'list' },
        read_file: { name: 'read', args: { path: 'filePath' } },
        write_file: { name: 'write', args: { path: 'filePath' } },
        replace_in_file: { name: 'edit', args: { path: 'filePath', old_text: 'oldString', new_text: 'newString' } },
        search: { name: 'grep' },
        find_files: { name: 'glob' },
        run_command: { name: 'bash' },
        todo_write: { name: 'todowrite' },
    },
    vscode: {
        list_files: { name: 'list_dir' },
        read_file: { name: 'read_file', args: { path: 'filePath' } },
        write_file: { name: 'create_file', args: { path: 'filePath' } },
        replace_in_file: { name: 'replace_string_in_file', args: { path: 'filePath', old_text: 'oldString', new_text: 'newString' } },
        search: { name: 'grep_search', args: { pattern: 'query' } },
        find_files: { name: 'file_search', args: { pattern: 'query' } },
        run_command: { name: 'run_in_terminal' },
        todo_write: { name: 'manage_todo_list', args: { todos: 'todoList' } },
    },
};

export const STYLE_NAMES = Object.keys(STYLES);

const renameKeys = (object, mapping) => Object.fromEntries(Object.entries(object ?? {}).map(([key, value]) => [mapping[key] ?? key, value]));

/**
 * The tools under a style's names. Unknown or "native" styles return the tools untouched. Calls under the style's names
 * are mapped back to the internal tool; calls under the internal names keep working (a model may mix them up).
 */
export function styleTools(tools, style) {
    const map = STYLES[style];
    if (!map || !Object.keys(map).length) return tools;
    const toExternal = (internal) => map[internal]?.name ?? internal;
    const toInternal = new Map(Object.entries(map).map(([internal, entry]) => [entry.name, internal]));

    const definitions = tools.definitions.map((definition) => {
        const entry = map[definition.function.name];
        if (!entry) return definition;
        const args = entry.args ?? {};
        const { properties, required, ...rest } = definition.function.parameters ?? {};
        return {
            ...definition,
            function: {
                ...definition.function,
                name: entry.name,
                parameters: { ...rest, properties: renameKeys(properties, args), ...(required ? { required: required.map((key) => args[key] ?? key) } : {}) },
            },
        };
    });

    return {
        definitions,
        names: (tools.names ?? []).map(toExternal),
        /** The name the platform knows a call by, for tools that need to be recognised (the plan). */
        internalName: (name) => toInternal.get(name) ?? name,
        call(name, rawArguments) {
            const internal = toInternal.get(name) ?? name;
            const args = map[internal]?.args;
            if (!args || !toInternal.has(name)) return tools.call(internal, rawArguments);
            let parsed;
            try {
                parsed = typeof rawArguments === 'string' && rawArguments.trim() ? JSON.parse(rawArguments) : (rawArguments ?? {});
            } catch {
                return tools.call(internal, rawArguments);
            }
            const back = Object.fromEntries(Object.entries(args).map(([own, external]) => [external, own]));
            return tools.call(internal, renameKeys(parsed, back));
        },
    };
}

/** `AGENT_TOOLS` is a comma list of the platform's own tool names; anything that is not a name is ignored. */
export function parseToolList(raw) {
    const names = String(raw ?? '').split(',').map((entry) => entry.trim()).filter((entry) => /^[a-z][a-z0-9_]*$/.test(entry));
    return names.length ? names : null;
}

const ALL_STYLE_NAMES = new Map(Object.values(STYLES).flatMap((map) => Object.entries(map).map(([internal, entry]) => [entry.name, internal])));

/** The platform's own name for a tool called under any style's spelling (Bash, bash, run_in_terminal -> run_command). Unknown names stay as they are. */
export const canonicalToolName = (name) => ALL_STYLE_NAMES.get(name) ?? name;
