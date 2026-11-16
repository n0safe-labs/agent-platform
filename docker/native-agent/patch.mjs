// Unified diff parsing and hunk application for `apply_patch`: pure functions, no I/O, no shell.
// The caller resolves and confines every path (patch headers are untrusted text from a model).

export class PatchError extends Error {}

const NULL_PATH = '/dev/null';

/** `a/src/x.ts`, `b/src/x.ts`, `src/x.ts`, `"a/x y.ts"` or /dev/null (null). */
function headerPath(raw) {
    let value = String(raw).replace(/\r$/, '').split('\t')[0].trim();
    if (!value) return null;
    if (/^".*"$/.test(value)) value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    if (value === NULL_PATH) return null;
    return value.replace(/^[ab]\//, '');
}

/** Files and hunks of a unified diff: [{oldPath, newPath, hunks:[{oldStart, oldCount, newStart, newCount, lines}]}]. */
export function parsePatch(patch) {
    if (typeof patch !== 'string' || !patch.trim()) throw new PatchError('patch must be a unified diff (--- / +++ / @@ lines)');
    const lines = patch.replace(/\r\n/g, '\n').split('\n');
    const files = [];
    let current = null;
    let hunk = null;
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (line.startsWith('--- ')) {
            const next = lines[index + 1] ?? '';
            if (!next.startsWith('+++ ')) throw new PatchError(`a file header needs a +++ line after "${line.slice(0, 80)}"`);
            current = { oldPath: headerPath(line.slice(4)), newPath: headerPath(next.slice(4)), hunks: [] };
            files.push(current);
            hunk = null;
            index += 1;
            continue;
        }
        if (line.startsWith('@@')) {
            if (!current) throw new PatchError('a hunk (@@) appeared before a ---/+++ file header');
            const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
            if (!match) throw new PatchError(`bad hunk header: ${line.slice(0, 80)}`);
            hunk = {
                oldStart: Number(match[1]),
                oldCount: match[2] === undefined ? 1 : Number(match[2]),
                newStart: Number(match[3]),
                newCount: match[4] === undefined ? 1 : Number(match[4]),
                lines: [],
            };
            current.hunks.push(hunk);
            continue;
        }
        if (!hunk) continue; // index / mode / rename preamble is not needed to apply a text patch
        if (line.startsWith('\\')) {
            if (hunk.lines.length) hunk.lines[hunk.lines.length - 1].noNewline = true;
            continue;
        }
        if (line === '') {
            if (index === lines.length - 1) break;
            throw new PatchError('unexpected blank line inside a hunk (context lines start with a space)');
        }
        const tag = line[0];
        const text = line.slice(1);
        if (tag === ' ') hunk.lines.push({ type: 'context', text });
        else if (tag === '+') hunk.lines.push({ type: 'add', text });
        else if (tag === '-') hunk.lines.push({ type: 'remove', text });
        else throw new PatchError(`unexpected line inside a hunk: ${line.slice(0, 80)}`);
    }
    if (!files.length) throw new PatchError('no file headers found: a unified diff starts with --- and +++ lines');
    for (const file of files) {
        const name = file.newPath ?? file.oldPath ?? 'file';
        if (!file.hunks.length) throw new PatchError(`${name}: no hunks (binary or empty diffs are not supported)`);
        if (file.oldPath === null && file.newPath === null) throw new PatchError('a file header names /dev/null on both sides');
    }
    return files;
}

/** The position of `block` nearest `wanted`, or -1. Bounded by the file length. */
function findBlock(lines, block, wanted) {
    if (!block.length) return Math.max(0, Math.min(wanted, lines.length));
    const matches = (at) => at >= 0 && at + block.length <= lines.length && block.every((line, index) => lines[at + index] === line);
    if (matches(wanted)) return wanted;
    for (let distance = 1; distance <= lines.length; distance++) {
        if (matches(wanted + distance)) return wanted + distance;
        if (matches(wanted - distance)) return wanted - distance;
    }
    return -1;
}

/** Apply hunks to the text of one file: {text, added, removed}. Throws PatchError when a hunk does not match. */
export function applyHunks(text, hunks) {
    const source = String(text ?? '');
    const trailingNewline = source === '' || source.endsWith('\n');
    const lines = source === '' ? [] : source.split('\n');
    if (trailingNewline && lines.length) lines.pop();
    let offset = 0;
    let added = 0;
    let removed = 0;
    for (const [index, hunk] of hunks.entries()) {
        const oldBlock = hunk.lines.filter((line) => line.type !== 'add').map((line) => line.text);
        const newBlock = hunk.lines.filter((line) => line.type !== 'remove').map((line) => line.text);
        if (oldBlock.length !== hunk.oldCount || newBlock.length !== hunk.newCount) {
            throw new PatchError(`hunk ${index + 1} (@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@) has ${oldBlock.length} old and ${newBlock.length} new lines; the patch is malformed or lost context lines`);
        }
        const base = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
        const at = findBlock(lines, oldBlock, base + offset);
        if (at < 0) throw new PatchError(`hunk ${index + 1} (@@ -${hunk.oldStart},${hunk.oldCount} @@) does not match the file: its context changed or the patch does not belong to this file`);
        lines.splice(at, oldBlock.length, ...newBlock);
        offset += newBlock.length - oldBlock.length;
        added += hunk.lines.filter((line) => line.type === 'add').length;
        removed += hunk.lines.filter((line) => line.type === 'remove').length;
    }
    const lastLine = hunks[hunks.length - 1]?.lines.at(-1);
    const noFinalNewline = Boolean(lastLine?.noNewline) && lastLine.type !== 'remove';
    const body = lines.join('\n');
    const output = !lines.length ? '' : noFinalNewline ? body : trailingNewline ? `${body}\n` : body;
    return { text: output, added, removed };
}
