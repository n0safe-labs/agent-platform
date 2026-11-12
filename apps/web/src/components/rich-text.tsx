import { useEffect, useId, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalLinkIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';

/** Mermaid diagrams and self-contained HTML apps are rendered, not shown as code: the agent explains with them. */
export function Mermaid({ code }: { code: string }) {
    const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const [svg, setSvg] = useState('');
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let cancelled = false;
        setSvg('');
        setFailed(false);
        void (async () => {
            try {
                const mermaid = (await import('mermaid')).default;
                const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
                mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', fontFamily: 'inherit' });
                const rendered = await mermaid.render(`mermaid-${reactId}`, code);
                if (!cancelled) setSvg(rendered.svg);
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [code, reactId]);

    if (failed) {
        return (
            <div className="rich-note">
                This diagram could not be rendered. The source is below.
                <pre className="session-code mt-2">{code}</pre>
            </div>
        );
    }
    if (!svg) return <div className="rich-note flex items-center gap-2"><Loader2Icon className="size-4 animate-spin" /> Rendering the diagram…</div>;
    return <div className="rich-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A small dynamic app (one HTML document) runs sandboxed: it cannot read the dashboard, its cookies or its storage. */
function HtmlApp({ html }: { html: string }) {
    const open = () => {
        // A blob tab inherits the dashboard's origin, so the agent's HTML must stay inside a sandboxed frame there too.
        const frame = JSON.stringify(html).replace(/</g, '\\u003c');
        const page = `<!doctype html><body style="margin:0"><iframe style="border:0;width:100vw;height:100vh" sandbox="allow-scripts allow-forms allow-modals"></iframe><script>document.querySelector('iframe').srcdoc=${frame}</script>`;
        const url = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
        window.open(url, '_blank', 'noopener');
    };
    return (
        <div className="rich-app">
            <div className="rich-app-bar">
                <span>Interactive explanation</span>
                <Button type="button" variant="ghost" size="xs" onClick={open}><ExternalLinkIcon /> Open</Button>
            </div>
            <iframe sandbox="allow-scripts allow-forms allow-modals" srcDoc={html} title="Interactive explanation from the agent" loading="lazy" />
        </div>
    );
}

/**
 * Markdown with the pieces an agent's answer actually uses: fenced code, a diagram, or a small app.
 * GitHub-flavoured markdown (tables, task lists) is on; raw HTML in the markdown is not.
 */
export function RichText({ markdown }: { markdown: string }) {
    const components = useMemo(
        () => ({
            pre({ children }: { children?: React.ReactNode }) {
                const child = Array.isArray(children) ? children[0] : children;
                const props = (child as { props?: { className?: string; children?: React.ReactNode } } | null)?.props ?? {};
                const language = /language-([\w-]+)/.exec(props.className ?? '')?.[1];
                const text = String(props.children ?? '').replace(/\n$/, '');
                if (language === 'mermaid') return <Mermaid code={text} />;
                if (language === 'html') return <HtmlApp html={text} />;
                return (
                    <div className="rich-code">
                        {language ? <div className="rich-code-lang">{language}</div> : null}
                        <pre><code>{text}</code></pre>
                    </div>
                );
            },
            a({ href, children }: { href?: string; children?: React.ReactNode }) {
                return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
            },
        }),
        [],
    );
    return (
        <div className="rich-text">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{markdown}</ReactMarkdown>
        </div>
    );
}
