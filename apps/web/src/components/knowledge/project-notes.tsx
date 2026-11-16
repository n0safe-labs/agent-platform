import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DownloadIcon, FilePlusIcon, FileTextIcon, PencilIcon, PencilLineIcon, Trash2Icon, UploadIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, ListSkeleton, LoadingButton, Notice, SelectField, TextField, toast, type Option } from '@/components/app/kit';
import { useKnowledgeProjects } from '@/components/knowledge/source-dialog';
import { downloadMarkdown, noteBody, noteTitle, NOTE_FILE_MAX } from '@/components/knowledge/notes-file';
import { KnowledgeFreshnessBadge } from '@/components/knowledge/freshness-badge';
import { NOTE_TEMPLATES, templateBodyOf } from '@/components/knowledge/note-templates';
import { invalidateRouters, orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { sizeLabel } from '@/lib/knowledge';

type WriteMode = 'create' | 'append' | 'replace';

const MODES: Array<Option<WriteMode>> = [
    { value: 'create', label: 'Create a page' },
    { value: 'append', label: 'Add a note to a page' },
    { value: 'replace', label: 'Replace a page' },
];

/** Notes listed per page. */
const PAGE_SIZE = 20;
/** The server never lists more than this many pages, however far you page (`NOTES_PAGE_LIMIT`). */
const NOTE_PAGE_CAP = 200;

const authorBadge = (author: string | null): string => (!author ? 'Imported' : author.startsWith('agent:') ? 'Agent' : 'Person');

/** The project's hand-written "Project notes": search and page through them, write new ones, rename, append to or replace one. */
export function ProjectNotes({ ready, isAdmin }: { ready: boolean; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const projects = useKnowledgeProjects();
    const [scope, setScope] = useState('');
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    const [offset, setOffset] = useState(0);
    const [editor, setEditor] = useState<{ mode: WriteMode; page?: string } | null>(null);
    const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const projectScope = scope || projects[0]?.value || '';

    // Typing a search settles before it reaches the server; a new search starts at the first page.
    useEffect(() => {
        const id = setTimeout(() => {
            setQuery(search.trim());
            setOffset(0);
        }, 300);
        return () => clearTimeout(id);
    }, [search]);

    const notes = useQuery({
        ...orpc.knowledge.notesOverview.queryOptions({ input: { scope: projectScope, limit: PAGE_SIZE, offset, ...(query ? { query } : {}) } }),
        enabled: ready && Boolean(projectScope),
    });
    const pages = notes.data?.pages ?? [];
    const total = Math.min(notes.data?.total ?? 0, NOTE_PAGE_CAP);
    // Deleting a page's last row (or another tab narrowing the list) must not leave the view on an empty page.
    useEffect(() => {
        if (notes.data && !notes.data.pages.length && notes.data.total > 0 && offset > 0) setOffset(0);
    }, [notes.data, offset]);
    const refresh = () => void invalidateRouters(queryClient, 'knowledge');
    const fail = (error: Error) => toast.error(error.message);
    const remove = useMutation(orpc.knowledge.notesRemove.mutationOptions({ onSuccess: () => { toast.success('Note deleted'); refresh(); }, onError: fail }));
    const rename = useMutation(orpc.knowledge.notesRename.mutationOptions({ onSuccess: () => { toast.success('Note renamed'); setRenaming(null); refresh(); }, onError: fail }));
    const importNote = useMutation(orpc.knowledge.notesWrite.mutationOptions({ onSuccess: () => { toast.success('Note imported'); refresh(); }, onError: fail }));

    const onFile = async (file: File | undefined) => {
        if (!file || !projectScope) return;
        const text = await file.text();
        const body = noteBody(text).trim();
        if (!body) return toast.error('That file is empty');
        if (body.length > NOTE_FILE_MAX) return toast.error(`That file is longer than ${NOTE_FILE_MAX} characters: split it first`);
        importNote.mutate({ scope: projectScope, mode: 'create', title: noteTitle(file.name, text), body });
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    <FileTextIcon className="size-4 text-muted-foreground" />
                    {notes.data?.source.name ?? 'Project notes'}
                    {notes.data ? <Badge variant="secondary">{total} {total === 1 ? 'page' : 'pages'}</Badge> : null}
                    {projectScope ? <KnowledgeFreshnessBadge scope={projectScope} /> : null}
                </CardTitle>
                <CardDescription>
                    What agents read for a project, and what they write while they work. {isAdmin ? 'You can write here too.' : 'Only an administrator can change these pages.'}
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {projects.length ? (
                    <SelectField label="Project" value={projectScope} options={projects} onChange={(next) => { setScope(next); setEditor(null); setRenaming(null); setOffset(0); }} className="sm:max-w-sm" />
                ) : (
                    <EmptyState icon={<FileTextIcon />} title="No project to keep notes for">
                        Project notes belong to a project: connect one first, then its notes appear here.
                    </EmptyState>
                )}
                {!projectScope ? null : !ready || notes.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : notes.isError ? (
                    <Notice tone="err" title="Could not load the project notes">
                        {notes.error.message}
                        <Button size="sm" variant="outline" className="ml-3" onClick={() => void notes.refetch()}>Retry</Button>
                    </Notice>
                ) : (
                    <>
                        <form role="search" className="flex gap-2" onSubmit={(event) => event.preventDefault()}>
                            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search titles and text" maxLength={200} aria-label="Search the project notes" />
                            {search ? <Button type="button" size="sm" variant="ghost" onClick={() => setSearch('')}>Clear</Button> : null}
                        </form>
                        {isAdmin && !editor ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <Button size="sm" onClick={() => setEditor({ mode: 'create' })}><FilePlusIcon />Write a note</Button>
                                <LoadingButton size="sm" variant="outline" loading={importNote.isPending} onClick={() => fileInput.current?.click()}><UploadIcon />Import Markdown</LoadingButton>
                                <input ref={fileInput} type="file" accept=".md,.markdown,.txt,text/markdown" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void onFile(file); }} />
                            </div>
                        ) : null}
                        {!pages.length && !editor ? (
                            <EmptyState icon={<FileTextIcon />} title={query ? `No page matches “${query}”` : 'Nothing written yet'}>
                                {query ? 'Nothing in this project’s notes has those words. Try another search, or clear it.' : 'Notes kept by hand, and the notes agents add while they work, all show up here and in every agent\'s search.'}
                            </EmptyState>
                        ) : (
                            <>
                                {pages.length ? (
                                    <ul className="grid divide-y rounded-md border">
                                        {pages.map((page) => (
                                            <li key={page.id} className="grid gap-2 p-3">
                                                {renaming?.id === page.id ? (
                                                    <form
                                                        className="flex flex-wrap items-end gap-2"
                                                        onSubmit={(event) => {
                                                            event.preventDefault();
                                                            const title = renaming.title.trim();
                                                            if (title) rename.mutate({ scope: projectScope, id: page.id, title });
                                                        }}
                                                    >
                                                        <TextField label={`New title for “${page.title}”`} value={renaming.title} maxLength={120} onChange={(title) => setRenaming({ id: page.id, title })} className="min-w-0 flex-1" />
                                                        <LoadingButton type="submit" size="sm" disabled={!renaming.title.trim()} loading={rename.isPending}>Rename</LoadingButton>
                                                        <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
                                                    </form>
                                                ) : (
                                                    <>
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="min-w-0 break-words font-medium">{page.title}</span>
                                                            <Badge variant="outline">{authorBadge(page.author)}</Badge>
                                                            <span className="text-xs text-muted-foreground">{relativeTime(page.updatedAt)} · {sizeLabel(page.chars)}</span>
                                                        </div>
                                                        <p className="line-clamp-2 text-sm text-muted-foreground">{page.preview || 'Empty page.'}</p>
                                                        {isAdmin ? (
                                                            <div className="flex flex-wrap items-center gap-2">
                                                                <Button size="sm" variant="outline" onClick={() => setEditor({ mode: 'replace', page: page.title })}><PencilIcon />Edit</Button>
                                                                <Button size="sm" variant="outline" onClick={() => setRenaming({ id: page.id, title: page.title })}><PencilLineIcon />Rename</Button>
                                                                <ConfirmDialog destructive title={`Delete “${page.title}”?`} description="Agents can no longer find this page. This cannot be undone." confirmLabel="Delete page" onConfirm={() => remove.mutate({ scope: projectScope, id: page.id })}>
                                                                    <Button size="sm" variant="outline" className="text-destructive" disabled={remove.isPending}><Trash2Icon />Delete</Button>
                                                                </ConfirmDialog>
                                                            </div>
                                                        ) : null}
                                                    </>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                                {total > PAGE_SIZE ? (
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                        <span className="text-muted-foreground">{offset + 1}–{offset + pages.length} of {total}</span>
                                        <div className="flex gap-2">
                                            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                                            <Button size="sm" variant="outline" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
                                        </div>
                                    </div>
                                ) : null}
                                {notes.data && notes.data.total > NOTE_PAGE_CAP ? <p className="text-xs text-muted-foreground">Only the first {NOTE_PAGE_CAP} matching pages are listed: search to narrow them down.</p> : null}
                            </>
                        )}
                        {!isAdmin && pages.length ? <p className="text-xs text-muted-foreground">Read-only: an administrator can create, edit and delete project notes.</p> : null}
                    </>
                )}
                {editor && projectScope ? <NoteEditor scope={projectScope} pages={pages} mode={editor.mode} page={editor.page} onClose={() => setEditor(null)} /> : null}
            </CardContent>
        </Card>
    );
}

/** Create a page, add a note after an existing page, replace a page's whole text, or export the text as a Markdown file. */
function NoteEditor({ scope, pages, mode, page, onClose }: { scope: string; pages: Array<{ id: string; title: string }>; mode: WriteMode; page?: string; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [writeMode, setWriteMode] = useState<WriteMode>(mode);
    const [pageTitle, setPageTitle] = useState(page ?? '');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [template, setTemplate] = useState('');
    const chosen = pages.find((entry) => entry.title === pageTitle);
    const existing = useQuery({ ...orpc.knowledge.notesPage.queryOptions({ input: { scope, id: chosen?.id ?? '' } }), enabled: writeMode === 'replace' && Boolean(chosen) });
    const loaded = writeMode === 'replace' ? existing.data?.page : undefined;

    useEffect(() => {
        if (writeMode === 'replace' && loaded) setBody(loaded.body);
    }, [writeMode, loaded]);

    const write = useMutation(
        orpc.knowledge.notesWrite.mutationOptions({
            onSuccess: () => {
                toast.success(writeMode === 'create' ? 'Note created' : writeMode === 'replace' ? 'Note replaced' : 'Note added');
                void invalidateRouters(queryClient, 'knowledge');
                onClose();
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const invalid = !body.trim() || (writeMode === 'create' ? !title.trim() : !chosen) || (writeMode === 'replace' && !loaded);
    const submit = () => write.mutate({ scope, mode: writeMode, ...(writeMode === 'create' ? { title: title.trim() } : { page: pageTitle }), body: body.trim() });
    const exportTitle = (writeMode === 'create' ? title : pageTitle) || loaded?.title || 'note';

    return (
        <form className="grid gap-3 rounded-md border bg-muted/30 p-3" onSubmit={(event) => { event.preventDefault(); if (!invalid) submit(); }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{writeMode === 'create' ? 'Write a note' : writeMode === 'replace' ? 'Edit a note' : 'Add to a note'}</p>
                <div className="flex items-center gap-2">
                    {body.trim() && writeMode !== 'append' ? <Button type="button" size="sm" variant="outline" onClick={() => downloadMarkdown(exportTitle, body)}><DownloadIcon />Export .md</Button> : null}
                    <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
                </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <SelectField label="What to do" value={writeMode} options={MODES} onChange={(next) => { setWriteMode(next || 'create'); setBody(''); setTemplate(''); }} />
                {writeMode === 'create' ? (
                    <TextField label="Title" value={title} maxLength={120} onChange={setTitle} placeholder="Deploying to staging" />
                ) : (
                    <SelectField label="Page" value={pageTitle} options={pages.map((entry) => ({ value: entry.title, label: entry.title }))} onChange={(next) => { setPageTitle(next); setBody(''); }} placeholder="Choose a page" />
                )}
                {writeMode === 'create' ? (
                    <SelectField
                        className="sm:col-span-2"
                        label="Start from a template"
                        hint="Fills the text only: the title stays yours to write."
                        value={template}
                        options={NOTE_TEMPLATES.map((entry) => ({ value: entry.id, label: entry.name }))}
                        placeholder="Blank page"
                        clearLabel="Blank page"
                        onChange={(next) => {
                            const id = next === '' ? '' : String(next);
                            setTemplate(id);
                            setBody(templateBodyOf(id));
                        }}
                    />
                ) : null}
            </div>
            {writeMode === 'replace' && existing.isLoading ? <p className="text-xs text-muted-foreground">Loading the page…</p> : null}
            <Field
                label={writeMode === 'append' ? 'What to add' : 'Text (Markdown)'}
                htmlFor={`note-body-${scope}`}
                hint={writeMode === 'replace' ? 'Replaces the whole page: keep what you want to keep.' : writeMode === 'append' ? 'Added after the page’s current text.' : undefined}
            >
                <Textarea id={`note-body-${scope}`} rows={8} className="font-mono text-xs" maxLength={NOTE_FILE_MAX} value={body} onChange={(event) => setBody(event.target.value)} placeholder={'# Deploying to staging\n\nRun `make deploy ENV=staging`…'} />
            </Field>
            <div>
                <LoadingButton type="submit" size="sm" disabled={invalid} loading={write.isPending}>{writeMode === 'create' ? 'Create page' : writeMode === 'replace' ? 'Replace page' : 'Add to page'}</LoadingButton>
            </div>
        </form>
    );
}
