// Pure parsers for the output of common test runners: jest, vitest, mocha / TAP / node:test, pytest, go test, cargo test,
// phpunit and JUnit-style summaries (Maven surefire, Gradle, XML). Each returns
//   { runner, passed, failed, skipped, failures: [{name, file, message}] }
// or null when the text is not a format it knows. Heuristics over real output, not a promise: unknown formats fall back to the tail.

const MAX_FAILURES = 20;
const MAX_MESSAGE = 500;

const num = (value) => (value === undefined ? 0 : Number.parseInt(value, 10) || 0);
const message = (lines) => lines.map((line) => line.trim()).filter(Boolean).join(' ').slice(0, MAX_MESSAGE);
const strip = (text) => String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const count = (text, pattern) => num(pattern.exec(text)?.[1]);
const cap = (failures) => failures.slice(0, MAX_FAILURES).map((failure) => ({ name: failure.name, file: failure.file ?? '', message: failure.message ?? '' }));

function parseVitest(text) {
    const line = /^\s*Tests\s+(.*\(\d+\))\s*$/m.exec(text);
    if (!line || !/^\s*Test Files\s/m.test(text)) return null;
    const failures = [];
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const fail = /^\s*(?:FAIL|×)\s+(\S+?)\s+>\s+(.+?)\s*$/.exec(lines[index]);
        if (!fail || failures.some((entry) => entry.name === fail[2])) continue;
        const body = [];
        for (let next = index + 1; next < lines.length && body.length < 3; next++) {
            if (/^\s*(FAIL|⎯+)/.test(lines[next]) && body.length) break;
            if (/(Error|expected|received)/i.test(lines[next])) body.push(lines[next]);
        }
        failures.push({ name: fail[2], file: fail[1], message: message(body) });
    }
    return { runner: 'vitest', passed: count(line[1], /(\d+) passed/), failed: count(line[1], /(\d+) failed/), skipped: count(line[1], /(\d+) (?:skipped|todo)/), failures: cap(failures) };
}

function parseJest(text) {
    const line = /^Tests:\s+(.*total)\s*$/m.exec(text);
    if (!line) return null;
    const failures = [];
    let file = '';
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const suite = /^\s*FAIL\s+(\S+)/.exec(lines[index]);
        if (suite) file = suite[1];
        const bullet = /^\s*●\s+(.+?)\s*$/.exec(lines[index]);
        if (!bullet || /Console|obsolete/.test(bullet[1]) || failures.some((entry) => entry.name === bullet[1])) continue;
        const body = [];
        for (let next = index + 1; next < lines.length && body.length < 4; next++) {
            if (/^\s*●/.test(lines[next])) break;
            if (/\S/.test(lines[next]) && !/^\s*at /.test(lines[next])) body.push(lines[next]);
        }
        failures.push({ name: bullet[1], file, message: message(body) });
    }
    return { runner: 'jest', passed: count(line[1], /(\d+) passed/), failed: count(line[1], /(\d+) failed/), skipped: count(line[1], /(\d+) (?:skipped|todo)/), failures: cap(failures) };
}

function parseNodeTest(text) {
    const tests = /^ℹ tests (\d+)/m.exec(text);
    if (!tests || !/^ℹ pass \d+/m.test(text)) return null;
    const failures = [];
    for (const match of text.matchAll(/^\s*✖\s+(.+?)(?:\s+\([\d.]+ms\))?\s*$/gm)) if (!failures.some((entry) => entry.name === match[1]) && !/failing tests:/i.test(match[1])) failures.push({ name: match[1] });
    return { runner: 'node:test', passed: count(text, /^ℹ pass (\d+)/m), failed: count(text, /^ℹ fail (\d+)/m), skipped: count(text, /^ℹ skipped (\d+)/m), failures: cap(failures) };
}

function parseTap(text) {
    if (!/^1\.\.\d+/m.test(text) && !/^# pass \d+/m.test(text)) return null;
    const ok = [...text.matchAll(/^ok \d+/gm)].length;
    const notOk = [...text.matchAll(/^not ok \d+/gm)];
    const skipped = [...text.matchAll(/^ok \d+.*# (?:SKIP|skip)/gm)].length;
    const failures = [];
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const match = /^not ok \d+\s*-?\s*(.*)$/.exec(lines[index]);
        if (!match) continue;
        const body = [];
        for (let next = index + 1; next < lines.length && body.length < 6 && !/^(not )?ok \d+/.test(lines[next]); next++) if (/^\s+(message|error|file|at):/.test(lines[next])) body.push(lines[next]);
        const file = /file:\s*['"]?([^'"\s]+)/.exec(body.join('\n'))?.[1] ?? '';
        failures.push({ name: match[1].replace(/\s+# .*/, '') || `test ${notOk.length}`, file, message: message(body.filter((line) => !/file:/.test(line))) });
    }
    const passed = count(text, /^# pass (\d+)/m) || ok - skipped;
    return { runner: 'tap', passed, failed: /^# fail \d+/m.test(text) ? count(text, /^# fail (\d+)/m) : notOk.length, skipped: /^# skip(?:ped)? \d+/m.test(text) ? count(text, /^# skip(?:ped)? (\d+)/m) : skipped, failures: cap(failures) };
}

function parseMocha(text) {
    const passing = /^\s*(\d+) passing/m.exec(text);
    if (!passing) return null;
    const failures = [];
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const match = /^\s{2}(\d+)\) (.+)$/.exec(lines[index]);
        if (!match || !/^\s{2}\d+\) /.test(lines[index]) || index < lines.findIndex((line) => /^\s*\d+ failing/.test(line))) continue;
        const body = [];
        let file = '';
        for (let next = index + 1; next < lines.length && !/^\s{2}\d+\) /.test(lines[next]); next++) {
            if (/^\s+at /.test(lines[next])) file = file || /\(?([^\s()]+:\d+)(?::\d+)?\)?$/.exec(lines[next])?.[1] || '';
            else if (/\S/.test(lines[next]) && body.length < 4) body.push(lines[next]);
        }
        failures.push({ name: match[2].trim(), file, message: message(body) });
    }
    return { runner: 'mocha', passed: num(passing[1]), failed: count(text, /^\s*(\d+) failing/m), skipped: count(text, /^\s*(\d+) pending/m), failures: cap(failures) };
}

function parseGo(text) {
    if (!/^(ok|FAIL)\s+\S+\s+[\d.]+s|^--- (PASS|FAIL|SKIP):|^FAIL\s*$/m.test(text) || /^={3,}.*test session starts/m.test(text)) return null;
    const verbose = /^\s*--- (PASS|FAIL|SKIP):/m.test(text);
    const failures = [];
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index++) {
        const match = /^\s*--- FAIL: (\S+)/.exec(lines[index]);
        if (!match) continue;
        const body = [];
        for (let next = index + 1; next < lines.length && /^\s{4}/.test(lines[next]) && body.length < 4; next++) body.push(lines[next]);
        const file = /^\s*([\w./-]+\.go):\d+/.exec(body[0] ?? '')?.[1] ?? '';
        failures.push({ name: match[1], file, message: message(body) });
    }
    if (verbose) return { runner: 'go test', passed: [...text.matchAll(/^\s*--- PASS:/gm)].length, failed: [...text.matchAll(/^\s*--- FAIL:/gm)].length, skipped: [...text.matchAll(/^\s*--- SKIP:/gm)].length, failures: cap(failures) };
    const failedPackages = [...text.matchAll(/^FAIL\s+(\S+)\s+[\d.]+s/gm)];
    return { runner: 'go test', passed: [...text.matchAll(/^ok\s+\S+\s+[\d.]+s/gm)].length, failed: failures.length || failedPackages.length, skipped: 0, failures: failures.length ? cap(failures) : cap(failedPackages.map((match) => ({ name: match[1] }))), unit: failures.length ? 'tests' : 'packages' };
}

function parseCargo(text) {
    const results = [...text.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
    if (!results.length) return null;
    const failures = [];
    for (const match of text.matchAll(/^test (\S+) \.\.\. FAILED$/gm)) {
        const section = new RegExp(`---- ${match[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} stdout ----\\n([\\s\\S]*?)(?:\\n\\n|\\n----|$)`).exec(text)?.[1] ?? '';
        const panic = /panicked at ([^\s:]+:\d+)(?::\d+)?:?\n?([\s\S]*)/.exec(section);
        failures.push({ name: match[1], file: panic?.[1] ?? '', message: message((panic?.[2] ?? section).split('\n').slice(0, 3)) });
    }
    return { runner: 'cargo test', passed: results.reduce((sum, match) => sum + num(match[1]), 0), failed: results.reduce((sum, match) => sum + num(match[2]), 0), skipped: results.reduce((sum, match) => sum + num(match[3]), 0), failures: cap(failures) };
}

function parsePhpunit(text) {
    const ok = /^OK \((\d+) tests?, \d+ assertions?\)/m.exec(text);
    const bad = /^Tests: (\d+), Assertions: \d+(.*)\.$/m.exec(text);
    if (!ok && !bad) return null;
    const failures = [];
    for (const match of text.matchAll(/^\d+\) (\S+)\n([\s\S]*?)(?=\n\d+\) |\n(?:FAILURES|ERRORS)!|\nTests:|(?![\s\S]))/gm)) {
        const body = match[2].split('\n');
        const file = /^(\/?[\w./\\-]+\.php):\d+/m.exec(match[2])?.[1] ?? '';
        failures.push({ name: match[1], file, message: message(body.filter((line) => !/\.php:\d+$/.test(line.trim())).slice(0, 3)) });
    }
    if (ok) return { runner: 'phpunit', passed: num(ok[1]), failed: 0, skipped: 0, failures: [] };
    const tail = bad[2];
    const failed = count(tail, /Failures: (\d+)/) + count(tail, /Errors: (\d+)/);
    const skipped = count(tail, /Skipped: (\d+)/) + count(tail, /Incomplete: (\d+)/);
    return { runner: 'phpunit', passed: Math.max(0, num(bad[1]) - failed - skipped), failed, skipped, failures: cap(failures) };
}

function parsePytest(text) {
    const summary = [...text.matchAll(/^\s*(?:={2,}\s*)?((?:\d+ (?:passed|failed|skipped|errors?|xfailed|xpassed|deselected|warnings?)(?:, )?)+) in [\d.]+s?[^\n]*$/gm)].pop();
    if (!summary || /^Tests:/m.test(text)) return null;
    const failures = [];
    for (const match of text.matchAll(/^(?:FAILED|ERROR) (\S+?)(?: - (.*))?$/gm)) {
        const id = match[1];
        failures.push({ name: id, file: id.split('::')[0], message: (match[2] ?? '').slice(0, MAX_MESSAGE) });
    }
    return { runner: 'pytest', passed: count(summary[1], /(\d+) passed/), failed: count(summary[1], /(\d+) failed/) + count(summary[1], /(\d+) errors?/), skipped: count(summary[1], /(\d+) skipped/), failures: cap(failures) };
}

function parseJunit(text) {
    // Maven surefire: the totals line has no "Time elapsed"; per-class lines do.
    const lines = [...text.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)([^\n]*)/g)];
    if (lines.length) {
        const totals = lines.filter((match) => !/Time elapsed/.test(match[5])).pop();
        const picked = totals ? [totals] : lines;
        const failures = [];
        for (const match of text.matchAll(/^\[(?:ERROR|FAIL)\]\s+(?:Failures:\s*\n\[ERROR\]\s+)?(\S+\.\w+):(\d+)\s+(.*)$/gm)) failures.push({ name: match[1], file: match[1].split('.').slice(0, -1).join('/'), message: match[3] });
        for (const match of text.matchAll(/^\[ERROR\]\s+(\w+)\(([\w.]+)\)\s+Time elapsed.*<<<\s+(?:FAILURE|ERROR)!/gm)) failures.push({ name: `${match[2]}.${match[1]}` });
        const total = picked.reduce((sum, match) => sum + num(match[1]), 0);
        const failed = picked.reduce((sum, match) => sum + num(match[2]) + num(match[3]), 0);
        const skipped = picked.reduce((sum, match) => sum + num(match[4]), 0);
        return { runner: 'junit', passed: Math.max(0, total - failed - skipped), failed, skipped, failures: cap(failures) };
    }
    const gradle = /(\d+) tests? completed(?:, (\d+) failed)?(?:, (\d+) skipped)?/.exec(text);
    if (gradle) {
        const failures = [...text.matchAll(/^(\S.*?) > (\S.*?) FAILED$/gm)].map((match) => ({ name: `${match[1]} > ${match[2]}` }));
        return { runner: 'gradle', passed: Math.max(0, num(gradle[1]) - num(gradle[2]) - num(gradle[3])), failed: num(gradle[2]), skipped: num(gradle[3]), failures: cap(failures) };
    }
    const suite = /<testsuites?\b[^>]*\btests="(\d+)"[^>]*/.exec(text);
    if (suite) {
        const attr = (name) => num(new RegExp(`\\b${name}="(\\d+)"`).exec(suite[0])?.[1]);
        const failed = attr('failures') + attr('errors');
        return { runner: 'junit-xml', passed: Math.max(0, num(suite[1]) - failed - attr('skipped')), failed, skipped: attr('skipped'), failures: cap([...text.matchAll(/<testcase\b[^>]*\bname="([^"]*)"(?:[^>]*\bclassname="([^"]*)")?[^>]*>\s*<(?:failure|error)\b[^>]*?(?:message="([^"]*)")?/g)].map((match) => ({ name: match[1], file: match[2] ?? '', message: match[3] ?? '' }))) };
    }
    return null;
}

const PARSERS = [parseVitest, parseJest, parseNodeTest, parseTap, parseMocha, parseCargo, parsePhpunit, parsePytest, parseGo, parseJunit];

/** Which runner printed `output`, and what it says; null when nothing is recognised. */
export function parseTestOutput(output) {
    const text = strip(output);
    for (const parser of PARSERS) {
        const parsed = parser(text);
        if (parsed) return parsed;
    }
    return null;
}

/** The last `max` characters of the output (the part that holds the verdict), cut at a line start. */
export function rawTail(output, max = 3000) {
    const text = strip(output).trimEnd();
    if (text.length <= max) return text;
    const slice = text.slice(text.length - max);
    return slice.slice(slice.indexOf('\n') + 1 || 0);
}
