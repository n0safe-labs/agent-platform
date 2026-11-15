export type SearchKind = 'job' | 'workflow' | 'note';

/** One row the dashboard can show, already carrying where it goes. */
export interface SearchHit {
    id: string;
    kind: SearchKind;
    title: string;
    snippet: string;
    link: string;
    updatedAt: string | null;
}

export interface SearchGroup {
    items: SearchHit[];
    total: number;
}

export type SearchGroups = Record<'jobs' | 'workflows' | 'notes', SearchGroup>;

export const SEARCH_GROUP: Record<SearchKind, keyof SearchGroups> = {
    job: 'jobs',
    workflow: 'workflows',
    note: 'notes',
};

/** Collapsed, bounded plain text for a hit; never the whole page. */
export function snippetOf(text: string | null | undefined, chars = 180): string {
    return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, chars);
}
