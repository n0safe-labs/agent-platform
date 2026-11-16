import { GitlabError, type GitlabClient } from './gitlab.client';

/** An attachment or an external link on a GitLab issue, in the shape the mirror sync understands. */
export interface GitlabTicketAsset {
    id: string;
    name: string;
    url: string;
    contentType: string | null;
    size: number | null;
}

export interface GitlabTicketLink {
    title: string;
    url: string;
}

/** What the mirror sync needs from a ticket platform. Structural: the sync never imports a platform. */
export interface GitlabTicketAssets {
    list(scope: string, number: number): Promise<{ attachments: GitlabTicketAsset[]; links: GitlabTicketLink[] }>;
    download(asset: GitlabTicketAsset): Promise<{ bytes: Uint8Array; contentType: string; name: string }>;
    upload(scope: string, number: number, file: { name: string; contentType: string; bytes: Uint8Array }): Promise<{ url: string } | null>;
    link(scope: string, number: number, link: GitlabTicketLink): Promise<{ url: string } | null>;
}

const MARKDOWN_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
const BARE_URL = /https?:\/\/[^\s)"'<>]+/g;

const nameFromUrl = (url: string): string => {
    const path = url.split('?')[0] ?? url;
    const last = path.slice(path.lastIndexOf('/') + 1);
    try {
        return decodeURIComponent(last) || 'attachment';
    } catch {
        return last || 'attachment';
    }
};

const isUpload = (url: string): boolean => /\/uploads\//.test(new URL(url).pathname);

/** Every issue description and note, with the links people put in them. */
function textOf(parts: Array<string | null | undefined>): string {
    return parts.filter((part): part is string => Boolean(part)).join('\n');
}

/**
 * GitLab has no attachment or remote-link API on issues: uploads live on the project (`/uploads/…`) and links are
 * markdown. So attachments are the upload URLs the issue mentions, and a copy is uploaded to the project then noted on
 * the issue so people see it.
 */
export function gitlabTicketAssets(client: () => Promise<GitlabClient>): GitlabTicketAssets {
    return {
        list: async (scope, number) => {
            const api = await client();
            const [item, notes] = await Promise.all([api.item(scope, 'issues', number), api.notes(scope, 'issues', number).catch(() => [])]);
            const text = textOf([item?.description, ...notes.map((note) => note.body)]);
            const attachments = new Map<string, GitlabTicketAsset>();
            const links = new Map<string, GitlabTicketLink>();
            for (const match of text.matchAll(MARKDOWN_LINK)) {
                const title = match[1]?.trim() ?? '';
                const url = match[2] ?? '';
                if (isUpload(url)) attachments.set(url, { id: url, name: title || nameFromUrl(url), url, contentType: null, size: null });
                else links.set(url, { title: title || nameFromUrl(url), url });
            }
            for (const match of text.matchAll(BARE_URL)) {
                const url = match[0];
                if (!isUpload(url)) continue;
                attachments.set(url, { id: url, name: nameFromUrl(url), url, contentType: null, size: null });
            }
            return { attachments: [...attachments.values()], links: [...links.values()] };
        },
        download: async (asset) => {
            const api = await client();
            const file = await api.download(asset.url);
            return { ...file, name: asset.name };
        },
        upload: async (scope, number, file) => {
            const api = await client();
            const uploaded = await api.uploadFile(scope, file);
            // A project upload is not on the issue by itself: a note carries it, and the next list() finds it there.
            const absolute = uploaded.url.startsWith('http') ? uploaded.url : `${api.base}${uploaded.url}`;
            await api.createNote(scope, 'issues', number, `[${file.name}](${absolute})`);
            return { url: absolute };
        },
        link: async (scope, number, link) => {
            if (!/^https?:\/\//.test(link.url)) throw new GitlabError('Only http(s) links can be copied to a GitLab issue', 400);
            const api = await client();
            await api.createNote(scope, 'issues', number, `Related: [${link.title || link.url}](${link.url})`);
            return { url: link.url };
        },
    };
}
