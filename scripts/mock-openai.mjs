// TEST-ONLY scripted OpenAI-compatible API (what 9router looks like to the platform). It replaces the model, nothing else:
// the real native agent, real tools and real worker container do the work. Decides its next step from the tool results
// already in the conversation, so it also proves tool output reaches the model. Never use it for real work.
import http from 'node:http';

const PORT = Number(process.env.PORT || 4300);
const REQUIRED_KEY = process.env.REQUIRED_KEY || '';
const log = [];

const call = (id, name, args) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const answer = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });

function next(messages) {
    const tools = messages.filter((m) => m.role === 'tool');
    const prompt = String(messages.find((m) => m.role === 'user')?.content ?? '');
    if (prompt.includes('MODEL-ERROR')) return { status: 500, body: { error: 'model exploded' } };
    switch (tools.length) {
        case 0: return call('t1', 'read_file', { path: 'calc.py' });
        case 1:
            if (!tools[0].content.includes('a - b')) return answer('calc.py did not contain the bug I expected');
            return call('t2', 'replace_in_file', { path: 'calc.py', old_text: 'a - b', new_text: 'a + b' });
        case 2: return call('t3', 'write_file', { path: 'test_calc.py', content: 'from calc import add\nassert add(2, 3) == 5\nprint("ok")\n' });
        case 3: return call('t4', 'run_command', { command: 'python3 test_calc.py' });
        default:
            return tools[3].content.includes('exit code 0')
                ? answer('Fixed add() to return a + b, added test_calc.py and ran it: it passes.')
                : answer(`The test failed: ${tools[3].content}`);
    }
}

http.createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const auth = req.headers.authorization || '';
    if (req.url === '/_log') return send(200, log);
    if (REQUIRED_KEY && auth !== `Bearer ${REQUIRED_KEY}`) { log.push({ path: req.url, rejected: true }); return send(401, { error: 'invalid api key' }); }
    if (req.method === 'GET' && req.url === '/v1/models') {
        log.push({ path: req.url, auth: Boolean(auth) });
        return send(200, { object: 'list', data: [{ id: 'e2e-combo', object: 'model' }, { id: 'other-model', object: 'model' }] });
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
            const body = JSON.parse(raw);
            const step = next(body.messages);
            log.push({ path: req.url, model: body.model, auth: auth === `Bearer ${REQUIRED_KEY}`, tools: body.tools?.length ?? 0, toolResults: body.messages.filter((m) => m.role === 'tool').length });
            if (step.status) return send(step.status, step.body);
            send(200, step);
        });
        return;
    }
    send(404, { error: 'not found' });
}).listen(PORT, '0.0.0.0', () => console.log(`mock openai on :${PORT}`));
