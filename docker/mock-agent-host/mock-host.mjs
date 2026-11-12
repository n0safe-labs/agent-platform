// TEST-ONLY mock of the agent host (AHP over WebSocket). It replaces the model, nothing else:
// it runs inside the real hardened worker container, edits the real /workspace checkout, and
// speaks the same wire protocol the controller uses. Never use it for real work.
import { WebSocketServer } from 'ws';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const token = process.env.AHP_TOKEN;
const port = Number(process.env.AHP_PORT || 8790);
delete process.env.AHP_TOKEN;
if (!token) { console.error('AHP_TOKEN required'); process.exit(1); }

const wss = new WebSocketServer({
  host: '0.0.0.0', port,
  verifyClient: (info, done) => {
    const tkn = new URL(info.req.url ?? '/', 'ws://x').searchParams.get('tkn');
    done(tkn === token, 403, 'Forbidden');
  },
});
console.log(`mock agent host listening on :${port} (token redacted)`);

const chatUri = 'ahp-chat:/mock-chat';
wss.on('connection', (socket) => {
  const reply = (id, result) => socket.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const push = (channel, action) => socket.send(JSON.stringify({ method: 'action', params: { channel, action, serverSeq: 1 } }));
  socket.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.method === 'initialize') return reply(m.id, { protocolVersion: '1.0.0', serverSeq: 1, snapshots: [] });
    if (m.method === 'subscribe') {
      const channel = m.params.channel;
      const state = channel === 'ahp-root://'
        ? { agents: [{ provider: 'copilotcli', displayName: 'Mock', protectedResources: [] }] }
        : channel.startsWith('ahp-session') ? { lifecycle: 'creating', defaultChat: chatUri, chats: [{ resource: chatUri }] } : {};
      reply(m.id, { snapshot: { resource: channel, state, fromSeq: 1 } });
      if (channel.startsWith('ahp-session')) setTimeout(() => push(channel, { type: 'session/ready', state: { defaultChat: chatUri, chats: [{ resource: chatUri }] } }), 50);
      return;
    }
    if (m.method === 'createSession') return reply(m.id, null);
    if (m.method === 'dispatchAction' && m.params.action?.type === 'chat/turnStarted') {
      const { channel, action } = m.params;
      const prompt = String(action.message?.text ?? '');
      const emit = (type, extra = {}) => push(channel, { type, turnId: action.turnId, ...extra });
      emit('chat/delta', { content: 'Looking at calc.py. ' });
      try {
        if (prompt.includes('MOCK-SLEEP')) execFileSync('sleep', ['45']);
        if (prompt.includes('MOCK-EVIL')) {
          symlinkSync('/etc/passwd', '/workspace/evil-link');
          mkdirSync('/workspace/.github/workflows', { recursive: true });
          writeFileSync('/workspace/.github/workflows/pwn.yml', 'on: push\n');
        } else if (prompt.includes('MOCK-NOOP')) {
          // change nothing
        } else {
          const file = '/workspace/calc.py';
          writeFileSync(file, readFileSync(file, 'utf8').replace('a - b', 'a + b'));
          writeFileSync('/workspace/test_calc.py', 'from calc import add\nassert add(2, 3) == 5\n');
        }
        emit('chat/delta', { content: 'Fixed add() to return a + b and added a test.' });
        if (prompt.includes('MOCK-SPAWN')) {
          const requests = [
            { title: 'Follow-up: add subtract() tests', body: 'Needs coverage. token ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
            { repository: 'evil/other', title: 'Out of scope request' },
            { title: 'Third request beyond the limit' },
          ];
          emit('chat/delta', { content: '\n```agent-spawn\n' + JSON.stringify({ requests }) + '\n```\n' });
        }
      } catch (e) { emit('chat/delta', { content: `error: ${e.message}` }); }
      setTimeout(() => emit('chat/turnComplete'), 100);
    }
  });
});
