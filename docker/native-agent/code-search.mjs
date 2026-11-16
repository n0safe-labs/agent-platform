// Regex heuristics shared by `symbol_search` and `file_outline`: definition/reference matchers (ripgrep-style
// regular expressions, evaluated in-process, never handed to a shell) and import lines per language.

export class SymbolPatternError extends Error {}

const MODIFIERS = '(?:(?:export|default|declare|pub(?:\\([^)]*\\))?|public|private|protected|internal|static|abstract|final|sealed|partial|async|override|virtual|readonly|synchronized|native|open|data)\\s+)*';
const DEFINITION_KEYWORDS = '(?:function\\s*\\*?|class|interface|type|enum|record|struct|trait|union|module|namespace|def|fn|func|fun|const|let|var|val|impl)';

/**
 * A RegExp for one kind of symbol search.
 * `any` is the pattern as written; `definition` anchors declaration forms; `reference` wraps it as a whole token.
 */
export function symbolMatcher(pattern, kind = 'any') {
    if (typeof pattern !== 'string' || !pattern.trim()) throw new SymbolPatternError('pattern is required');
    if (pattern.length > 300) throw new SymbolPatternError('pattern must be at most 300 characters');
    const body = kind === 'definition'
        ? `^(?:\\s*${MODIFIERS}${DEFINITION_KEYWORDS}\\s+(?:${pattern})\\b|\\s*${MODIFIERS}(?:${pattern})\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)\\s*(?:(?::[^{;=]+)?\\s*(?:\\{|=>)|:\\s*[^{;=]+;))`
        : kind === 'reference'
            ? `(?:^|[^\\w$])(?:${pattern})(?:[^\\w$]|$)`
            : pattern;
    try {
        return new RegExp(body);
    } catch (error) {
        throw new SymbolPatternError(`pattern is not a valid regular expression: ${error.message}`);
    }
}

const IMPORT_RULES = {
    js: [
        /^\s*import\s+(?:type\s+)?(?:[\w$*{}\s,]+\s+from\s+)?['"][^'"]+['"]/,
        /^\s*(?:const|let|var)\s+[\w${}\s,]+\s*=\s*require\(\s*['"][^'"]+['"]\s*\)/,
        /^\s*export\s+(?:type\s+)?[\w${}\s*,]+\s+from\s+['"][^'"]+['"]/,
    ],
    py: [/^\s*(?:from\s+[\w.]+\s+)?import\s+\S/],
    go: [/^\s*import\s+(?:\(|[\w.]+\s+")/],
    java: [/^\s*import\s+(?:static\s+)?[\w.*]+\s*;?/],
    cs: [/^\s*using\s+(?:static\s+)?[\w.]+\s*;/],
    rb: [/^\s*require(?:_relative)?\s+['"]/],
    rs: [/^\s*(?:pub\s+)?use\s+[\w:{},*\s]+;?/, /^\s*extern\s+crate\s+/],
    php: [/^\s*(?:require|include)(?:_once)?\s*[\s(]/, /^\s*use\s+[\w\\{},\s]+;/],
};

/** Import/require lines of a source text: [{line, text}], bounded. Heuristic: a line inside a string can match. */
export function importsInSource(text, language, { limit = 200 } = {}) {
    const rules = IMPORT_RULES[language];
    if (!rules) return [];
    const out = [];
    let goBlock = false;
    const push = (index, line) => {
        out.push({ line: index + 1, text: line.trimEnd() });
    };
    for (const [index, line] of String(text).split('\n').entries()) {
        if (out.length >= limit) break;
        if (line.length > 300) continue;
        if (language === 'go') {
            if (goBlock) {
                if (/^\s*\)\s*$/.test(line)) goBlock = false;
                else if (/^\s*(?:[\w.]+\s+)?"[^"]+"\s*$/.test(line)) push(index, line);
                continue;
            }
            if (/^\s*import\s*\(\s*$/.test(line)) {
                goBlock = true;
                push(index, line);
                continue;
            }
        }
        if (rules.some((rule) => rule.test(line))) push(index, line);
    }
    return out;
}
