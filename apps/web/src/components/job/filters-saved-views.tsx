import { useState } from 'react';
import { BookmarkIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { addSavedView, describeSavedView, type SavedView } from '@/lib/job-list';

/** The filter values a saved view remembers; the name is typed in the dialog. */
export type ViewDraft = Omit<SavedView, 'id' | 'name'>;

/**
 * The saved views above the table, each one click to apply, plus the dialog that names the current filters.
 * Views live in this browser only; the parent owns and persists the list.
 */
export function SavedViews({ views, draft, open, onOpenChange, onApply, onDelete, onSave }: {
    views: SavedView[];
    draft: ViewDraft;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onApply: (view: SavedView) => void;
    onDelete: (id: string) => void;
    onSave: (next: SavedView[]) => void;
}) {
    const [name, setName] = useState('');

    const save = () => {
        if (!name.trim()) return;
        onSave(addSavedView(views, { name, ...draft }));
        setName('');
        onOpenChange(false);
    };

    return (
        <>
            {views.length ? (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Saved views">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground"><BookmarkIcon className="size-3.5" aria-hidden="true" />Saved</span>
                    {views.map((view) => (
                        <span key={view.id} className="inline-flex items-center rounded-full border bg-card text-xs shadow-xs" title={describeSavedView(view)}>
                            <button type="button" className="max-w-40 truncate rounded-l-full py-1 pr-1.5 pl-2.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => onApply(view)}>
                                {view.name}
                            </button>
                            <button type="button" className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`Forget the saved view ${view.name}`} onClick={() => onDelete(view.id)}>
                                <XIcon className="size-3" />
                            </button>
                        </span>
                    ))}
                </div>
            ) : null}

            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogContent className="sm:max-w-sm">
                    <form
                        className="grid gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            save();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>Save these filters</DialogTitle>
                            <DialogDescription>They stay in this browser and appear above the jobs table as one click.</DialogDescription>
                        </DialogHeader>
                        <Input autoFocus value={name} maxLength={60} placeholder="For example: My failing jobs" aria-label="Name of the saved view" onChange={(event) => setName(event.target.value)} />
                        <p className="text-xs text-muted-foreground">{describeSavedView(draft)}</p>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
                            <Button type="submit" disabled={!name.trim()}>Save</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
