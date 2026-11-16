// Regex outline engine for source files (classes, functions, methods, types, exports) for js/ts, py, go, java/kt,
// cs, rb, rs and php. Pure and heuristic: a map of a file, not a parser. Kept apart from the tools so the symbol index
// can reuse it without importing the tool dispatcher.
import path from 'node:path';

const OUTLINE_LANGUAGES = {
    js: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts'],
    py: ['py', 'pyi'],
    go: ['go'],
    java: ['java', 'kt', 'scala'],
    cs: ['cs'],
    rb: ['rb'],
    rs: ['rs'],
    php: ['php'],
};
const MODS = '(?:(?:public|private|protected|internal|static|abstract|final|sealed|partial|override|virtual|async|synchronized|readonly|open|data|default|native)\\s+)';
const OUTLINE_RULES = {
    js: [
        ['class', /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/],
        ['function', /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/],
        ['function', /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>/],
        ['type', /^\s*(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/],
        ['export', /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/],
        ['export', /^\s*export\s+default\s+(?!class|function|async)([A-Za-z_$][\w$]*)/],
        ['method', /^\s{2,}(?:(?:public|private|protected|static|async|override|get|set|readonly)\s+)*([A-Za-z_$#][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;=]+)?\{\s*$/],
    ],
    py: [
        ['class', /^\s*class\s+([A-Za-z_]\w*)/],
        ['function', /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/],
    ],
    go: [
        ['function', /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/],
        ['type', /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/],
        ['type', /^type\s+([A-Za-z_]\w*)\s/],
    ],
    java: [
        ['class', new RegExp(`^\\s*${MODS}*(?:class|interface|enum|record|object|trait)\\s+([A-Za-z_]\\w*)`)],
        ['function', new RegExp(`^\\s*${MODS}+(?:<[^>]+>\\s*)?[\\w<>\\[\\],.? ]+?\\s+([A-Za-z_]\\w*)\\s*\\([^;]*$`)],
        ['function', /^\s*(?:override\s+)?(?:private\s+|protected\s+|internal\s+)?fun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)/],
        ['function', /^\s*(?:override\s+)?def\s+([A-Za-z_]\w*)/],
    ],
    cs: [
        ['class', new RegExp(`^\\s*${MODS}*(?:class|interface|enum|record|struct)\\s+([A-Za-z_]\\w*)`)],
        ['function', new RegExp(`^\\s*${MODS}+(?:<[^>]+>\\s*)?[\\w<>\\[\\],.? ]+?\\s+([A-Za-z_]\\w*)\\s*\\([^;]*$`)],
    ],
    rb: [
        ['class', /^\s*(?:class|module)\s+([\w:]+)/],
        ['function', /^\s*def\s+((?:self\.)?[A-Za-z_]\w*[?!=]?)/],
    ],
    rs: [
        ['function', /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/],
        ['type', /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union|mod|type)\s+([A-Za-z_]\w*)/],
        ['impl', /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+([^{]+?)\s*\{?\s*$/],
    ],
    php: [
        ['class', /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/],
        ['function', /^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+&?([A-Za-z_]\w*)/],
    ],
};
const NOT_SYMBOLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'function', 'with', 'do', 'try', 'new', 'await', 'typeof', 'throw', 'foreach', 'when', 'using', 'lock']);

export function outlineLanguage(file) {
    const ext = path.extname(String(file)).slice(1).toLowerCase();
    return Object.keys(OUTLINE_LANGUAGES).find((language) => OUTLINE_LANGUAGES[language].includes(ext)) ?? null;
}

/** Symbols of a source text by regex heuristics: [{line, kind, name, text}] in file order. Not a parser: a map, not a promise. */
export function outlineSource(text, language) {
    const rules = OUTLINE_RULES[language];
    if (!rules) return [];
    const out = [];
    const lines = String(text).split('\n');
    for (let index = 0; index < lines.length && out.length < 500; index++) {
        const line = lines[index];
        if (line.length > 400) continue;
        for (const [kind, pattern] of rules) {
            const match = pattern.exec(line);
            if (!match || NOT_SYMBOLS.has(match[1])) continue;
            // An exported arrow function matches both the function and the export rule: first rule wins.
            out.push({ line: index + 1, kind, name: match[1], text: line.trimEnd() });
            break;
        }
    }
    return out;
}
