import { memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckIcon, SquareIcon, ExternalLinkIcon } from 'lucide-react';
import { CopyButton } from '@/components/session/copy-button';
import { langLabel, parseMarkdown, tokenizeCode, type Align, type Block, type Inline, type TokenKind } from '@/lib/markdown';
import { cn } from '@/lib/utils';

const TOKEN_CLASS: Record<TokenKind, string> = {
    plain: '',
    keyword: 'text-info font-medium',
    string: 'text-success',
    number: 'text-warning',
    comment: 'text-muted-foreground italic',
    key: 'text-info',
    literal: 'text-warning',
    variable: 'text-warning',
    flag: 'text-muted-foreground',
    add: 'bg-success/10 text-success',
    del: 'bg-destructive/10 text-destructive',
    hunk: 'text-info',
};

/** Internal `/…` links go through the router; everything else opens in a new tab. */
export function SafeLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
    const cls = cn('text-primary underline decoration-primary/30 underline-offset-4 transition-colors hover:decoration-primary', className);
    if (href.startsWith('/')) return <Link to={href} className={cls}>{children}</Link>;
    const external = /^https?:/i.test(href);
    return (
        <a href={href} {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})} className={cn(cls, 'break-words')}>
            {children}
            {external ? <ExternalLinkIcon className="ml-0.5 inline size-3 -translate-y-px opacity-60" aria-hidden="true" /> : null}
        </a>
    );
}

function InlineView({ parts }: { parts: Inline[] }) {
    return (
        <>
            {parts.map((part, index): ReactNode => {
                switch (part.type) {
                    case 'text':
                        return part.text;
                    case 'bold':
                        return <strong key={index} className="font-semibold">{part.text}</strong>;
                    case 'italic':
                        return <em key={index}>{part.text}</em>;
                    case 'strike':
                        return <del key={index} className="opacity-70">{part.text}</del>;
                    case 'code':
                        return <code key={index} className="rounded-md border bg-muted/60 px-1.5 py-0.5 font-mono text-[0.85em] break-words">{part.text}</code>;
                    case 'link':
                        return <SafeLink key={index} href={part.href}>{part.text}</SafeLink>;
                }
            })}
        </>
    );
}

export function CodeBlock({ lang, text }: { lang: string; text: string }) {
    const tokens = useMemo(() => tokenizeCode(lang, text), [lang, text]);
    return (
        <figure className="group/code overflow-hidden rounded-lg border bg-muted/40">
            <figcaption className="flex items-center justify-between border-b bg-muted/60 py-0.5 pr-1 pl-3 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                <span>{langLabel(lang)}</span>
                <CopyButton text={text} label="Copy code" />
            </figcaption>
            <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre" tabIndex={0}>
                <code>
                    {tokens.map((token, index) => (token.kind === 'plain' ? token.text : <span key={index} className={TOKEN_CLASS[token.kind]}>{token.text}</span>))}
                </code>
            </pre>
        </figure>
    );
}

const ALIGN: Record<NonNullable<Align>, string> = { left: 'text-left', center: 'text-center', right: 'text-right' };

function BlockView({ block, compact }: { block: Block; compact: boolean }) {
    switch (block.type) {
        case 'paragraph':
            return <p className="whitespace-pre-line"><InlineView parts={block.inlines} /></p>;
        case 'heading':
            return (
                <p role="heading" aria-level={block.level + 2} className={cn('mt-2 font-semibold tracking-tight first:mt-0', block.level === 1 ? 'text-lg' : block.level === 2 ? 'text-base' : 'text-sm uppercase tracking-wide text-muted-foreground')}>
                    <InlineView parts={block.inlines} />
                </p>
            );
        case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            const tasks = block.checks.some((check) => check !== null);
            return (
                <Tag className={cn('grid gap-1.5', tasks ? 'list-none' : block.ordered ? 'list-decimal pl-5 marker:text-muted-foreground' : 'list-disc pl-5 marker:text-muted-foreground')}>
                    {block.items.map((item, at) => {
                        const check = block.checks[at];
                        return (
                            <li key={at} className={cn(check !== null && 'flex items-start gap-2')}>
                                {check === null || check === undefined ? null : (
                                    <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded border', check ? 'border-success bg-success/15 text-success' : 'text-muted-foreground')} role="img" aria-label={check ? 'Done' : 'Not done'}>
                                        {check ? <CheckIcon className="size-3" /> : <SquareIcon className="size-3 opacity-0" />}
                                    </span>
                                )}
                                <span className={cn(check && 'text-muted-foreground line-through decoration-muted-foreground/40')}><InlineView parts={item} /></span>
                            </li>
                        );
                    })}
                </Tag>
            );
        }
        case 'code':
            return <CodeBlock lang={block.lang} text={block.text} />;
        case 'quote':
            return (
                <blockquote className="grid gap-2 border-l-2 border-primary/40 pl-3 text-muted-foreground">
                    {block.blocks.map((inner, index) => <BlockView key={index} block={inner} compact={compact} />)}
                </blockquote>
            );
        case 'rule':
            return <hr className="my-1 border-border" />;
        case 'table':
            return (
                <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-max border-collapse text-left text-[0.9em]">
                        <thead className="bg-muted/60">
                            <tr>
                                {block.head.map((cell, at) => (
                                    <th key={at} scope="col" className={cn('border-b px-3 py-1.5 font-medium whitespace-nowrap', ALIGN[block.align[at] ?? 'left'])}><InlineView parts={cell} /></th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {block.rows.map((row, at) => (
                                <tr key={at} className="border-b last:border-0 odd:bg-transparent even:bg-muted/20">
                                    {row.map((cell, index) => (
                                        <td key={index} className={cn('px-3 py-1.5 align-top', ALIGN[block.align[index] ?? 'left'])}><InlineView parts={cell} /></td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
    }
}

/** An assistant reply as safe markdown: the parser yields data, so nothing here can inject markup. */
export const Markdown = memo(function Markdown({ text, compact = false }: { text: string; compact?: boolean }) {
    const blocks = useMemo(() => parseMarkdown(text), [text]);
    return (
        <div className={cn('grid min-w-0 break-words', compact ? 'gap-2 text-[13px] leading-relaxed' : 'gap-3 text-sm leading-7')}>
            {blocks.map((block, index) => <BlockView key={index} block={block} compact={compact} />)}
        </div>
    );
});
