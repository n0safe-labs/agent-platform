import { describe, expect, it } from 'vitest';
import { assertSafeUrl, parseExtensionDescriptor, previewOf } from './descriptor';

const manifest = {
    id: 'hello',
    kind: 'extension',
    name: 'Hello',
    description: 'Says hello',
    version: '1.0.0',
    sdk: 2,
    permissions: ['tools'],
};
const descriptor = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({ manifest, module: 'https://plugins.example.com/hello/index.mjs', sha256: 'a'.repeat(64), ...overrides });

describe('extension descriptor validation', () => {
    it('accepts a valid extension descriptor and previews what it asks for', () => {
        const parsed = parseExtensionDescriptor(descriptor({ tools: [{ name: 'say_hello', description: 'Say hello', readOnly: true }] }));
        const preview = previewOf(parsed);
        expect(preview).toMatchObject({ id: 'hello', permissions: ['tools'], tools: [{ name: 'say_hello', readOnly: true }] });
    });

    it('refuses unsafe or malformed addresses and oversized payloads', () => {
        expect(() => assertSafeUrl('http://plugins.example.com/x', 'The descriptor')).toThrow('https');
        expect(() => assertSafeUrl('file:///etc/passwd', 'The descriptor')).toThrow('https');
        expect(() => assertSafeUrl('https://user:pw@plugins.example.com/x', 'The descriptor')).toThrow('credentials');
        expect(() => parseExtensionDescriptor(descriptor({ module: 'http://x.test/index.mjs' }))).toThrow('https');
        expect(() => parseExtensionDescriptor(descriptor({ sha256: 'not-a-checksum' }))).toThrow('SHA-256');
        expect(() => parseExtensionDescriptor('x'.repeat(256 * 1024 + 1))).toThrow('256 KB');
        expect(() => parseExtensionDescriptor('not json')).toThrow('valid JSON');
    });

    it('refuses a manifest that is not an extension, or tools that are not shaped right', () => {
        expect(() => parseExtensionDescriptor(descriptor({ manifest: { ...manifest, kind: 'notifier', permissions: undefined } }))).toThrow('Only extensions');
        expect(() => parseExtensionDescriptor(descriptor({ tools: [{ name: 'Not snake', description: 'x' }] }))).toThrow('lower_snake_case');
        expect(() => parseExtensionDescriptor(descriptor({ tools: [{ name: 'ok_tool' }] }))).toThrow('description');
        expect(() => parseExtensionDescriptor(descriptor({ tools: Array.from({ length: 41 }, (_, i) => ({ name: `tool_${i}`, description: 'x' })) }))).toThrow('at most 40');
        expect(() => parseExtensionDescriptor(JSON.stringify({ manifest: { ...manifest, permissions: ['network'] } }))).toThrow('network');
    });
});
