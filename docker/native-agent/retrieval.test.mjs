import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { buildFileIndex, chunkFile, rankChunks, readRetrievalConfig, retrievalCard, retrievalSection, selectWithinBudget, tokenize } from './retrieval.mjs';

const dirs = [];
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }); });

async function repo() {
    const root = await mkdtemp(path.join(tmpdir(), 'native-retrieval-'));
    dirs.push(root);
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
    await writeFile(path.join(root, 'src', 'billing.ts'), 'export function createInvoice(customer) {\n  return { customer, total: 0 };\n}\n');
    await writeFile(path.join(root, 'src', 'auth.ts'), 'export function verifyToken(token) {\n  return Boolean(token);\n}\n');
    await writeFile(path.join(root, 'src', 'README.md'), 'Billing invoices are created by the invoice service.\n');
    await writeFile(path.join(root, 'node_modules', 'x', 'billing.ts'), 'invoice invoice invoice\n');
    return root;
}

test('config reads the token budget and bounds', () => {
    assert.equal(readRetrievalConfig({}).tokens, 0);
    const config = readRetrievalConfig({ AGENT_RETRIEVAL_TOKENS: '900', AGENT_RETRIEVAL_TOP_K: '3' });
    assert.equal(config.tokens, 900);
    assert.equal(config.topK, 3);
});

test('tokenize and chunkFile split a file into citable overlapping chunks', () => {
    assert.deepEqual(tokenize('Create the Invoice, twice!'), ['create', 'the', 'invoice', 'twice']);
    const chunks = chunkFile('src/a.ts', Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n'), { chunkLines: 5, overlap: 2 });
    assert.equal(chunks.length, 4);
    assert.deepEqual({ path: chunks[0].path, start: chunks[0].startLine, end: chunks[0].endLine }, { path: 'src/a.ts', start: 1, end: 5 });
    assert.equal(chunks[1].startLine, 4, 'the overlap keeps context across the cut');
});

test('BM25 ranks the matching file first, skips ignored directories and cites path and lines', async () => {
    const root = await repo();
    const index = await buildFileIndex(root);
    const hits = rankChunks(index, 'create an invoice for a customer', { topK: 3 });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].path, 'src/billing.ts');
    assert.equal(hits[0].startLine, 1);
    assert.ok(hits.every((hit) => !hit.path.startsWith('node_modules/')));
    assert.equal(rankChunks(index, 'zzzz-unrelated').length, 0);
    const section = retrievalSection('invoice', hits);
    assert.match(section, /src\/billing\.ts:1-/);
    assert.match(section, /## Repository file retrieval/);
});

test('the token budget drops the chunks that do not fit and the card reports it', async () => {
    const root = await repo();
    const index = await buildFileIndex(root);
    const hits = rankChunks(index, 'invoice token billing verify', { topK: 6 });
    assert.ok(hits.length >= 2);
    const first = Math.ceil(hits[0].text.length / 4);
    const limited = selectWithinBudget(hits, first + 2);
    assert.equal(limited.hits.length, 1);
    assert.ok(limited.dropped >= 1);
    const card = retrievalCard({ query: 'invoice', hits: limited.hits, tokens: limited.tokens, budgetTokens: first + 2, dropped: limited.dropped, files: 4 });
    assert.equal(card.key, 'retrieval');
    assert.match(card.body, /more did not fit/);
    assert.match(card.table.rows[0][0], /^src\//);
});
