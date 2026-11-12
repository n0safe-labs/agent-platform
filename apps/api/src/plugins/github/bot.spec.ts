import { describe, expect, it } from 'vitest';
import { botIdentity, validateBotName } from './bot';

describe('validateBotName', () => {
    it.each(['atlas', 'Atlas', 'my-agent', 'forge-2', 'A1b', 'x'.repeat(34)])('accepts %s', (name) => {
        const result = validateBotName(name);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.slug).toBe(name.toLowerCase());
    });

    it.each([
        ['', 'least 3'],
        ['ab', 'least 3'],
        ['x'.repeat(35), 'at most'],
        ['has space', 'Only letters'],
        ['semi;colon', 'Only letters'],
        ['../x', 'Only letters'],
        ['-lead', 'Start and end'],
        ['trail-', 'Start and end'],
        ['dou--ble', 'double dashes'],
        ['GitHub', 'reserved'],
        ['copilot', 'reserved'],
        ['Bot', 'reserved'],
        ['émoji', 'Only letters'],
    ])('rejects %j (%s)', (name, reason) => {
        const result = validateBotName(name);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toContain(reason);
    });

    it('trims surrounding whitespace', () => {
        expect(validateBotName('  atlas  ')).toEqual({ ok: true, slug: 'atlas' });
    });
});

describe('botIdentity', () => {
    const app = { slug: 'Atlas', name: 'Atlas', appId: '4242', ownerLogin: 'N0SAFE' };

    it('derives the handle, labels and login from the slug', () => {
        expect(botIdentity(app)).toMatchObject({
            slug: 'atlas',
            handle: '@atlas',
            triggerLabel: 'atlas',
            triageLabel: 'atlas-review',
            botLogin: 'atlas[bot]',
            avatarUrl: 'https://avatars.githubusercontent.com/in/4242',
            ownerLogin: 'N0SAFE',
            assignee: null,
            speaksAs: 'app',
            speakerLogin: 'atlas[bot]',
        });
    });

    it('lets a connected real account speak as the bot: its login is the handle, assignment is automatic', () => {
        const bot = botIdentity({ ...app, speaker: { login: 'Atlas-Helper', id: 77 } });
        expect(bot).toMatchObject({ handle: '@Atlas-Helper', speaksAs: 'account', speakerLogin: 'Atlas-Helper', assignee: { login: 'Atlas-Helper', id: 77 } });
        expect(bot.avatarUrl).toContain('github.com/Atlas-Helper.png');
        expect(bot.mentionHandles).toEqual(['@atlas', '@Atlas-Helper']);
        expect(botIdentity(app).mentionHandles).toEqual(['@atlas']);
    });

    it('exposes the linked machine user only when both fields are set', () => {
        expect(botIdentity({ ...app, assigneeLogin: 'atlas-helper', assigneeGithubId: 9 }).assignee).toEqual({ login: 'atlas-helper', id: 9 });
        expect(botIdentity({ ...app, assigneeLogin: 'atlas-helper', assigneeGithubId: null }).assignee).toBeNull();
        expect(botIdentity({ ...app, assigneeLogin: null, assigneeGithubId: 9 }).assignee).toBeNull();
    });
});
