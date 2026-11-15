import { splitHighlight } from '@/lib/job-view';

/** Text with the search matches marked. Without a query it is just the text. */
export function Highlight({ text, query }: { text: string; query?: string }) {
    if (!query?.trim()) return <>{text}</>;
    return (
        <>
            {splitHighlight(text, query).map((segment, index) =>
                segment.match ? <mark key={index} className="rounded-sm bg-warning/30 px-0.5 text-foreground">{segment.text}</mark> : <span key={index}>{segment.text}</span>,
            )}
        </>
    );
}
