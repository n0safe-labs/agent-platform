import { describe, expect, it } from 'vitest';
import { actionTargets, applyMention, detectMention, exportFilename, findMessageIds, groupConversations, isRepositoryName, jobQuestion, matchPlaces, mergeRewrite, messageUrl, nextFeedback, pullRequestRef, visibleSuggestions, withFeedback, CAPABILITIES, EXAMPLE_PROMPTS, SLASH_COMMANDS, argRows, charCounter, cleanAsk, clockTime, dayKey, dayLabel, examplePrompts, expandSlash, filterConversations, firstPlaceholder, fillProject, groupMessages, groupTurns, hasPlaceholder, highlightTerms, jobIdFromPath, lastUserText, mergeMessages, pageContext, pollInterval, relatedJobs, runningMs, scopeName, sendBlock, shouldSend, slashCommand, slashMatches, stepDuration, stepOf, stepsSummary, toolLabel, withContext } from './assistant';

describe('examplePrompts', () => {
    it('keeps the placeholders until a project is picked', () => {
        expect(examplePrompts()).toEqual([...EXAMPLE_PROMPTS]);
        expect(examplePrompts('shop')).toContain('What is running on production for shop?');
        expect(examplePrompts('shop').some(hasPlaceholder)).toBe(false);
        expect(hasPlaceholder(EXAMPLE_PROMPTS[1])).toBe(true);
        expect(hasPlaceholder(EXAMPLE_PROMPTS[0])).toBe(false);
    });
});

describe('toolLabel', () => {
    it('speaks in words', () => {
        expect(toolLabel('search_knowledge')).toBe('Searched knowledge');
        expect(toolLabel('list_projects')).toBe('Looked up projects');
        expect(toolLabel('frobnicate')).toBe('Used frobnicate');
        expect(toolLabel(null)).toBe('Worked on it');
    });
});

describe('page context', () => {
    it('only a job page has one', () => {
        expect(jobIdFromPath('/jobs/abc-1')).toBe('abc-1');
        expect(jobIdFromPath('/reviews')).toBeNull();
        expect(pageContext('/jobs/abc-1')).toBe('I am looking at job abc-1.');
        expect(pageContext('/knowledge')).toBeUndefined();
    });
    it('goes into the first message only', () => {
        expect(withContext('hi', 'I am looking at job 1.', true)).toContain('job 1');
        expect(withContext('hi', 'I am looking at job 1.', false)).toBe('hi');
        expect(withContext('hi', undefined, true)).toBe('hi');
    });
});

describe('cleanAsk and shouldSend', () => {
    it('trims and bounds the text', () => {
        expect(cleanAsk('  hello ')).toBe('hello');
        expect(cleanAsk('   ')).toBeNull();
        expect(cleanAsk(3)).toBeNull();
        expect(cleanAsk('x'.repeat(9000))?.length).toBe(8000);
    });
    it('Enter sends, Shift+Enter does not, composing does not', () => {
        expect(shouldSend({ key: 'Enter', shiftKey: false })).toBe(true);
        expect(shouldSend({ key: 'Enter', shiftKey: true })).toBe(false);
        expect(shouldSend({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false);
        expect(shouldSend({ key: 'a', shiftKey: false })).toBe(false);
    });
});

describe('groupMessages and mergeMessages', () => {
    it('collapses consecutive tool steps', () => {
        const items = groupMessages([{ id: '1', role: 'user' }, { id: '2', role: 'tool' }, { id: '3', role: 'tool' }, { id: '4', role: 'assistant' }]);
        expect(items.map((item) => item.kind)).toEqual(['message', 'steps', 'message']);
        expect(items[1]).toMatchObject({ kind: 'steps', messages: [{ id: '2' }, { id: '3' }] });
    });
    it('merges by id without reordering what was there', () => {
        expect(mergeMessages([{ id: 'a', n: 1 }, { id: 'b', n: 1 }], [{ id: 'b', n: 2 }, { id: 'c', n: 1 }])).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 1 }]);
    });
});

const tool = (id: string, status: 'running' | 'ok' | 'error' = 'ok', extra: Record<string, unknown> = {}) => ({
    id,
    role: 'tool',
    content: '',
    toolName: 'list_projects',
    createdAt: '2026-01-01T00:00:00Z',
    tool: { name: 'list_projects', label: 'Looked up projects', status, args: {}, ms: 120, card: null, error: null, ...extra },
});
const msg = (id: string, role: string) => ({ id, role, content: id, toolName: null, createdAt: '2026-01-01T00:00:00Z', tool: null });

describe('groupTurns', () => {
    it('attaches steps to the reply that follows them', () => {
        const turns = groupTurns([msg('u', 'user'), tool('t1'), tool('t2'), msg('a', 'assistant')]);
        expect(turns.map((turn) => turn.kind)).toEqual(['user', 'reply']);
        expect(turns[1]).toMatchObject({ kind: 'reply', steps: [{ id: 't1' }, { id: 't2' }] });
    });
    it('keeps trailing steps as a group while there is no reply, and a reply without steps plain', () => {
        const turns = groupTurns([msg('u', 'user'), tool('t1', 'running'), msg('u2', 'user'), msg('a', 'assistant')]);
        expect(turns.map((turn) => turn.kind)).toEqual(['user', 'steps', 'user', 'reply']);
        expect(turns[3]).toMatchObject({ steps: [] });
    });
    it('falls back to the tool name for messages without tool data', () => {
        const step = stepOf({ ...msg('x', 'tool'), toolName: 'search_knowledge' });
        expect(step).toMatchObject({ label: 'Searched knowledge', status: 'ok', ms: null, card: null });
    });
});

describe('step summaries and timing', () => {
    it('summarizes done and live work', () => {
        expect(stepsSummary([{ status: 'ok' }, { status: 'ok' }])).toBe('Used 2 tools');
        expect(stepsSummary([{ status: 'ok' }])).toBe('Used 1 tool');
        expect(stepsSummary([{ status: 'ok' }, { status: 'error' }])).toBe('Used 2 tools · 1 failed');
        expect(stepsSummary([{ status: 'ok' }, { status: 'running' }], true)).toBe('Working · 1 of 2 done');
        expect(stepsSummary([], true)).toBe('Working');
    });
    it('formats durations', () => {
        expect(stepDuration(840)).toBe('840 ms');
        expect(stepDuration(1234)).toBe('1.2 s');
        expect(stepDuration(25_000)).toBe('25 s');
        expect(stepDuration(65_000)).toBe('1 m 5 s');
        expect(stepDuration(null)).toBe('');
        expect(runningMs('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:00:02Z'))).toBe(2000);
        expect(runningMs('nope', 1)).toBeNull();
    });
    it('turns arguments into tidy rows', () => {
        expect(argRows({ query: 'deploy', pull_request: 12, empty: '', none: null, filter: { a: 1 } })).toEqual([
            { key: 'query', value: 'deploy' },
            { key: 'pull request', value: '12' },
            { key: 'filter', value: '{"a":1}' },
        ]);
    });
});

describe('polling, recall and context', () => {
    it('polls only while busy', () => {
        expect(pollInterval(true)).toBe(1000);
        expect(pollInterval(false)).toBe(false);
        expect(pollInterval(undefined)).toBe(false);
    });
    it('recalls the last user message without the page context', () => {
        expect(lastUserText([msg('a', 'assistant')])).toBeNull();
        expect(lastUserText([{ role: 'user', content: '[Context: I am looking at job 1.]\n\nwhy?' }, { role: 'assistant', content: 'x' }])).toBe('why?');
    });
});

describe('slash commands', () => {
    it('matches while only /word is typed', () => {
        expect(slashMatches('/')?.length).toBe(SLASH_COMMANDS.length);
        expect(slashMatches('/re')?.map((command) => command.name)).toEqual(['review']);
        expect(slashMatches('/zzz')).toEqual([]);
        expect(slashMatches('hello')).toBeNull();
        expect(slashMatches('/review 12')).toBeNull();
    });
    it('knows a command with arguments and expands it', () => {
        expect(slashCommand('/review 12 of a/b')?.name).toBe('review');
        expect(slashCommand('/nope')).toBeNull();
        expect(expandSlash('/review 12 of a/b')).toBe('Review pull request of 12 of a/b');
        expect(expandSlash('/projects')).toBe('List the projects I can work on');
        expect(expandSlash('plain')).toBe('plain');
    });
    it('finds the first placeholder to select', () => {
        expect(firstPlaceholder('Review <number> of <owner/repo>')).toEqual({ start: 7, end: 15 });
        expect(firstPlaceholder('nothing')).toBeNull();
    });
});

describe('composer state', () => {
    it('shows the counter near the limit', () => {
        expect(charCounter(100)).toEqual({ show: false, left: 7900, over: false });
        expect(charCounter(7000).show).toBe(true);
        expect(charCounter(8001)).toMatchObject({ over: true, left: -1 });
    });
    it('explains why sending is blocked', () => {
        expect(sendBlock({ ready: true, busy: false, sending: false, length: 5 })).toBeNull();
        expect(sendBlock({ ready: false, busy: false, sending: false, length: 5 })).toMatch(/not set up/);
        expect(sendBlock({ ready: true, busy: true, sending: false, length: 5 })).toMatch(/still working/);
        expect(sendBlock({ ready: true, busy: false, sending: false, length: 9000 })).toMatch(/limited/);
    });
    it('fills a project into examples and offers six capabilities', () => {
        expect(fillProject('Test <app>', 'shop')).toBe('Test shop');
        expect(fillProject('Test <app>', null)).toBe('Test <app>');
        expect(CAPABILITIES).toHaveLength(10);
        expect(CAPABILITIES.map((item) => item.prompt)).toEqual(expect.arrayContaining(['Review the latest pull request of <project>', 'What failed today?', 'What is waiting for me?', 'Summarize the last release']));
        expect(fillProject(CAPABILITIES[0]?.prompt ?? '', 'acme/shop')).toBe('Review the latest pull request of acme/shop');
    });
});

describe('conversation list helpers', () => {
    const list = [{ title: 'Deploy review', scope: 'github:acme/shop' }, { title: '', scope: null }];
    it('filters by every word in title or project', () => {
        expect(filterConversations(list, '')).toHaveLength(2);
        expect(filterConversations(list, 'review shop')).toHaveLength(1);
        expect(filterConversations(list, 'new conv')).toHaveLength(1);
        expect(filterConversations(list, 'zzz')).toHaveLength(0);
    });
    it('names the project of a scope', () => {
        expect(scopeName('github:acme/shop')).toBe('acme/shop');
        expect(scopeName(null)).toBe('');
    });
});

describe('highlightTerms', () => {
    it('marks every query word, case-insensitively, keeping the text', () => {
        const parts = highlightTerms('Deploy the App to prod', 'app deploy');
        expect(parts.map((part) => part.text).join('')).toBe('Deploy the App to prod');
        expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(['Deploy', 'App']);
    });
    it('escapes regex characters and ignores one-letter words', () => {
        expect(highlightTerms('use c++ and a.b', 'c++ a.b').filter((part) => part.match).map((part) => part.text)).toEqual(['c++', 'a.b']);
        expect(highlightTerms('abc', 'a')).toEqual([{ text: 'abc', match: false }]);
        expect(highlightTerms('', 'abc')).toEqual([]);
    });
});

describe('clockTime', () => {
    it('is empty for nothing or garbage', () => {
        expect(clockTime('')).toBe('');
        expect(clockTime('nope')).toBe('');
        expect(clockTime('2026-01-01T00:00:00Z')).not.toBe('');
    });
});

describe('conversation list: pinned and export', () => {
    it('groups pinned first and keeps each order', () => {
        const list = [{ id: 'a', pinned: false }, { id: 'b', pinned: true }, { id: 'c', pinned: false }, { id: 'd', pinned: true }];
        const groups = groupConversations(list);
        expect(groups.pinned.map((entry) => entry.id)).toEqual(['b', 'd']);
        expect(groups.others.map((entry) => entry.id)).toEqual(['a', 'c']);
    });
    it('makes a safe file name', () => {
        expect(exportFilename('review-pr-112.md')).toBe('review-pr-112.md');
        expect(exportFilename('../../etc/passwd')).toBe('passwd.md');
        expect(exportFilename('my chat: v2?')).toBe('my chat- v2-.md');
        expect(exportFilename('')).toBe('conversation.md');
        expect(exportFilename(null, 'Deploy review')).toBe('Deploy review.md');
        expect(exportFilename('.hidden')).toBe('hidden.md');
    });
});

describe('message actions', () => {
    it('toggles the thumbs', () => {
        expect(nextFeedback(null, 'up')).toBe('up');
        expect(nextFeedback('up', 'up')).toBeNull();
        expect(nextFeedback('up', 'down')).toBe('down');
        const next = withFeedback([{ id: 'a', feedback: null }, { id: 'b', feedback: 'up' as const }], 'a', 'down');
        expect(next.map((message) => message.feedback)).toEqual(['down', 'up']);
    });
    it('shows suggestions only on the latest reply while idle', () => {
        expect(visibleSuggestions([' A ', 'a', '', 'B', 'C', 'D', 'E'], { busy: false, latest: true })).toEqual(['A', 'B', 'C', 'D']);
        expect(visibleSuggestions(['A'], { busy: true, latest: true })).toEqual([]);
        expect(visibleSuggestions(['A'], { busy: false, latest: false })).toEqual([]);
        expect(visibleSuggestions(undefined, { busy: false, latest: true })).toEqual([]);
    });
    it('finds the last reply and the last thing the person said', () => {
        const messages = [{ id: '1', role: 'user' }, { id: '2', role: 'assistant' }, { id: '3', role: 'tool' }, { id: '4', role: 'user' }, { id: '5', role: 'assistant' }];
        expect(actionTargets(messages)).toEqual({ lastReplyId: '5', lastUserId: '4' });
        expect(actionTargets([])).toEqual({ lastReplyId: null, lastUserId: null });
    });
    it('drops what an edit or a regenerate replaces, then merges', () => {
        const old = [{ id: '1', role: 'user' }, { id: '2', role: 'assistant' }, { id: '3', role: 'user' }, { id: '4', role: 'tool' }, { id: '5', role: 'assistant' }];
        expect(mergeRewrite(old, [{ id: '3', role: 'user' }, { id: '6', role: 'tool' }], { editedId: '3' }).map((m) => m.id)).toEqual(['1', '2', '3', '6']);
        expect(mergeRewrite(old, [{ id: '7', role: 'tool' }], { regenerate: true }).map((m) => m.id)).toEqual(['1', '2', '3', '7']);
        expect(mergeRewrite(old, [{ id: '8', role: 'tool' }], { editedId: 'missing' }).map((m) => m.id)).toEqual(['1', '2', '3', '4', '5', '8']);
    });
});

describe('message permalinks', () => {
    it('addresses the conversation and the message', () => {
        expect(messageUrl('c-1', 'm-1', 'https://agents.example')).toBe('https://agents.example/chat?c=c-1&m=m-1');
        expect(messageUrl('a b', 'm/1', '')).toBe('/chat?c=a+b&m=m%2F1');
    });
});

describe('job questions', () => {
    it('carries the human reference, the title and the id', () => {
        expect(jobQuestion({ id: 'j-1', sourceRef: '#112', issueTitle: 'Fix checkout' })).toContain('#112');
        expect(jobQuestion({ id: 'j-1', sourceRef: '#112', issueTitle: 'Fix checkout' })).toContain('Fix checkout');
        expect(jobQuestion({ id: 'j-1', sourceRef: '#112', issueTitle: 'Fix checkout' })).toContain('j-1');
        expect(jobQuestion({ id: 'j-2', sourceRef: '#7', issueTitle: null })).toContain('j-2');
    });
});

describe('find in a conversation', () => {
    const messages = [
        { id: 'u1', role: 'user', content: 'Review the checkout flow', created: '' },
        { id: 'a1', role: 'assistant', content: 'The checkout fails when the cart is empty.', created: '' },
        { id: 't1', role: 'tool', content: '', toolName: 'search_knowledge', tool: { label: 'Searched knowledge', args: { query: 'checkout' } } },
    ];
    it('matches every word across text, tool name and arguments', () => {
        expect(findMessageIds(messages, 'checkout')).toEqual(['u1', 'a1', 't1']);
        expect(findMessageIds(messages, 'cart empty')).toEqual(['a1']);
        expect(findMessageIds(messages, 'searched knowledge')).toEqual(['t1']);
        expect(findMessageIds(messages, 'nothing')).toEqual([]);
    });
    it('needs a query', () => {
        expect(findMessageIds(messages, '   ')).toEqual([]);
    });
});

describe('work linked from a conversation', () => {
    it('collects jobs from cards, proposals and actions once, first place winning by id', () => {
        const messages = [
            { actions: [{ label: 'Started a review', jobId: 'j1', href: '/jobs/j1' }] },
            { tool: { card: { type: 'job', job: { id: 'j1', title: 'Review #112', state: 'RUNNING', repository: 'acme/shop', href: '/jobs/j1' } } } },
            { tool: { card: { type: 'jobs', items: [{ id: 'j2', title: 'Fix checkout', state: 'SUCCEEDED', repository: 'acme/shop', href: null }] } } },
            { tool: { card: { type: 'proposal', jobId: 'j3', title: 'Test staging' } } },
            { tool: { card: { type: 'projects', items: [] } } },
        ];
        expect(relatedJobs(messages)).toEqual([
            { id: 'j1', title: 'Review #112', state: 'RUNNING', repository: 'acme/shop', href: '/jobs/j1' },
            { id: 'j2', title: 'Fix checkout', state: 'SUCCEEDED', repository: 'acme/shop', href: null },
            { id: 'j3', title: 'Test staging', state: '', repository: null, href: null },
        ]);
        expect(relatedJobs([])).toEqual([]);
    });
});

describe('day separators', () => {
    const now = new Date(2026, 0, 10, 12);
    const at = (day: number) => new Date(2026, 0, day, 9).toISOString();
    it('names today, yesterday and older days', () => {
        expect(dayLabel(at(10), now)).toBe('Today');
        expect(dayLabel(at(9), now)).toBe('Yesterday');
        expect(dayLabel(at(6), now)).toBe(new Date(at(6)).toLocaleDateString(undefined, { weekday: 'long' }));
        const older = new Date(2025, 11, 20, 9);
        expect(dayLabel(older.toISOString(), now)).toBe(older.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }));
        expect(dayLabel('nope', now)).toBe('');
    });
    it('compares local calendar days', () => {
        expect(dayKey(at(10))).toBe(dayKey(new Date(2026, 0, 10, 23).toISOString()));
        expect(dayKey(at(10))).not.toBe(dayKey(at(11)));
        expect(dayKey('nope')).toBe('');
    });
});

describe('composer mentions', () => {
    it('recognises owner/name', () => {
        expect(isRepositoryName('N0SAFE/deployer')).toBe(true);
        expect(isRepositoryName('deployer')).toBe(false);
        expect(isRepositoryName('a/b/c')).toBe(false);
    });
    it('detects @ at the start or after a space, not inside an address', () => {
        expect(detectMention('@', 1)).toEqual({ kind: 'project', query: '', start: 0, end: 1 });
        expect(detectMention('Review @dep', 11)).toEqual({ kind: 'project', query: 'dep', start: 7, end: 11 });
        expect(detectMention('mail me@example.com', 19)).toBeNull();
        expect(detectMention('Review @dep and more', 11)?.query).toBe('dep');
        expect(detectMention('Review @dep ', 12)).toBeNull();
    });
    it('detects # after a written owner/name', () => {
        expect(detectMention('Review N0SAFE/deployer#', 23)).toEqual({ kind: 'pull_request', query: '', repository: 'N0SAFE/deployer', start: 7, end: 23 });
        expect(detectMention('Review a/b#12', 13)).toMatchObject({ kind: 'pull_request', query: '12', repository: 'a/b', start: 7 });
    });
    it('needs a repository for #: written, or the conversation scope', () => {
        expect(detectMention('Review #', 8)).toBeNull();
        expect(detectMention('Review #', 8, 'not a repo')).toBeNull();
        expect(detectMention('Review #1', 9, 'acme/shop')).toEqual({ kind: 'pull_request', query: '1', repository: 'acme/shop', start: 7, end: 9 });
        expect(detectMention('Review x#1', 10, 'acme/shop')).toBeNull();
    });
    it('replaces the mention and moves the caret', () => {
        const mention = detectMention('Review @dep', 11);
        expect(mention && applyMention('Review @dep', mention, 'N0SAFE/deployer')).toEqual({ text: 'Review N0SAFE/deployer ', caret: 23 });
        const pull = detectMention('Review a/b#1 now', 12);
        expect(pull && applyMention('Review a/b#1 now', pull, pullRequestRef('a/b', 112))).toEqual({ text: 'Review a/b#112 now', caret: 15 });
    });
    it('matches projects by prefix first', () => {
        const places = [{ label: 'acme/web-shop' }, { label: 'acme/shop' }, { label: 'other/x' }];
        expect(matchPlaces(places, 'shop').map((p) => p.label)).toEqual(['acme/shop', 'acme/web-shop']);
        expect(matchPlaces(places, '').length).toBe(3);
        expect(matchPlaces(places, 'zzz')).toEqual([]);
        expect(matchPlaces(places, '', 2)).toHaveLength(2);
    });
});
