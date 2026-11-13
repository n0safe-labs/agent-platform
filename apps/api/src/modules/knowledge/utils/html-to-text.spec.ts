import { describe, expect, it } from 'vitest';
import { decodeEntities, htmlToText } from './html-to-text';

describe('htmlToText', () => {
    it('keeps headings, lists, links text and code, drops scripts, styles, nav, footer and aside', () => {
        const html = `<html><head><title>Guide &amp; FAQ</title><style>.a{}</style></head><body>
            <nav><a href="/x">Menu item</a></nav><aside>Sidebar</aside>
            <h1>Deploying</h1><p>Run <code>make ship</code> then read <a href="/docs/next">the next page</a>.</p>
            <script>alert('x < y')</script>
            <ul><li>one</li><li>two</li></ul>
            <pre>line 1
  indented</pre>
            <footer>Copyright</footer></body></html>`;
        const page = htmlToText(html);
        expect(page.title).toBe('Guide & FAQ');
        expect(page.text).toContain('# Deploying');
        expect(page.text).toContain('Run `make ship` then read the next page.');
        expect(page.text).toContain('- one\n- two');
        expect(page.text).toContain('```\nline 1\n  indented\n```');
        for (const gone of ['Menu item', 'Sidebar', 'alert', 'Copyright', '.a{}']) expect(page.text).not.toContain(gone);
        expect(page.links).toEqual(['/x', '/docs/next']);
    });

    it('prefers <main> content when the page has it', () => {
        const page = htmlToText('<body><div>Banner</div><main><h2>Real</h2><p>content</p></main><div>Other</div></body>');
        expect(page.text).toBe('## Real\n\ncontent');
    });

    it('falls back to the first h1 for the title and decodes entities', () => {
        const page = htmlToText('<h1>Rate &lt;limits&gt; &#38; quotas &#x41;</h1>');
        expect(page.title).toBe('Rate <limits> & quotas A');
    });

    it('survives broken and hostile markup quickly', () => {
        const hostile = '<script>'.repeat(50_000) + '<div <<< unclosed ' + '<a href="x'.repeat(20_000);
        const started = Date.now();
        const page = htmlToText(hostile);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(typeof page.text).toBe('string');
    });

    it('does not treat a lone < as a tag', () => {
        expect(htmlToText('<p>1 < 2 and 3 > 2</p>').text).toBe('1 < 2 and 3 > 2');
    });
});

describe('decodeEntities', () => {
    it('leaves unknown entities and invalid code points alone or blank', () => {
        expect(decodeEntities('&bogus; &#0; ok')).toBe('&bogus;   ok');
    });
});
