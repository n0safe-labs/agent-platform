import { useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { FileJsonIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { LoadingButton, Notice, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { parseMcpConfig, type McpImportRow } from './config-transfer';

interface RowResult {
    ok: boolean;
    message: string;
}

/**
 * Paste or pick a JSON file from "Export": every row is previewed as create or update by name, then saved
 * one at a time so a single bad server does not stop the rest. Tokens are never in the file, and an
 * update keeps the token already stored for that name.
 */
export function ConfigImportDialog({ existingNames, onClose, onImported }: { existingNames: string[]; onClose: () => void; onImported: () => void }) {
    const [text, setText] = useState('');
    const [results, setResults] = useState<Record<number, RowResult>>({});
    const [applying, setApplying] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const save = useMutation(orpc.mcp.save.mutationOptions());

    const plan = useMemo(() => {
        if (!text.trim()) return { rows: [] as McpImportRow[], error: null as string | null };
        try {
            return { rows: parseMcpConfig(text, existingNames), error: null };
        } catch (error) {
            return { rows: [] as McpImportRow[], error: error instanceof Error ? error.message : String(error) };
        }
    }, [text, existingNames]);

    const importable = plan.rows.filter((row) => !row.error);
    const allSettled = importable.length > 0 && importable.every((row) => results[row.index]);

    const apply = async () => {
        setApplying(true);
        let failed = 0;
        try {
            for (const row of importable) {
                try {
                    await save.mutateAsync({ name: row.name, url: row.url, enabled: row.enabled });
                    setResults((state) => ({ ...state, [row.index]: { ok: true, message: row.action === 'create' ? 'Created' : 'Updated' } }));
                } catch (error) {
                    failed += 1;
                    setResults((state) => ({ ...state, [row.index]: { ok: false, message: error instanceof Error ? error.message : String(error) } }));
                }
            }
            onImported();
            if (failed) toast.error('Some servers were not imported', { description: 'See the result on each row.' });
            else toast.success(`Imported ${importable.length} server${importable.length === 1 ? '' : 's'}`);
        } finally {
            setApplying(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Import MCP servers</DialogTitle>
                    <DialogDescription>
                        JSON from another installation's Export. Rows are matched by name: an existing name updates its address and switch, and keeps the token stored here.
                    </DialogDescription>
                </DialogHeader>

                <div className="grid gap-2">
                    <Textarea
                        rows={6}
                        className="font-mono text-xs"
                        aria-label="MCP servers JSON"
                        placeholder={'{\n  "version": 1,\n  "servers": [{ "name": "docs", "url": "https://docs.example.com/mcp", "enabled": true }]\n}'}
                        value={text}
                        onChange={(event) => { setText(event.target.value); setResults({}); }}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
                            <FileJsonIcon /> Choose file
                        </Button>
                        <input
                            ref={fileRef}
                            type="file"
                            accept="application/json,.json"
                            className="sr-only"
                            aria-label="MCP servers JSON file"
                            onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void file.text().then((value) => { setText(value); setResults({}); });
                                event.target.value = '';
                            }}
                        />
                        <span className="text-xs text-muted-foreground">{plan.rows.length ? `${importable.length} of ${plan.rows.length} rows ready` : null}</span>
                    </div>
                </div>

                {plan.error ? <Notice tone="err" title="Could not read this file">{plan.error}</Notice> : null}

                {plan.rows.length ? (
                    <div className="max-h-64 overflow-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Server</TableHead>
                                    <TableHead>Action</TableHead>
                                    <TableHead>Result</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {plan.rows.map((row) => {
                                    const result = results[row.index];
                                    return (
                                        <TableRow key={row.index}>
                                            <TableCell className="whitespace-normal">
                                                <span className="font-medium">{row.name || '—'}</span>
                                                <p className="break-all text-xs text-muted-foreground">{row.url || 'No address'}</p>
                                                {row.error ? <p className="text-xs text-destructive">{row.error}</p> : null}
                                            </TableCell>
                                            <TableCell>
                                                {row.error ? (
                                                    <Badge variant="outline" className="text-muted-foreground">Skipped</Badge>
                                                ) : (
                                                    <Badge variant={row.action === 'create' ? 'secondary' : 'outline'}>{row.action === 'create' ? 'Create' : 'Update'}</Badge>
                                                )}
                                                {row.enabled ? null : <span className="ml-1 text-xs text-muted-foreground">off</span>}
                                            </TableCell>
                                            <TableCell className={result ? (result.ok ? 'text-success' : 'text-destructive') : 'text-muted-foreground'}>
                                                {result ? result.message : row.error ? '—' : 'Pending'}
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                    </div>
                ) : null}

                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>{allSettled ? 'Close' : 'Cancel'}</Button>
                    <LoadingButton type="button" disabled={!importable.length} loading={applying} onClick={() => void apply()}>
                        Import {importable.length || ''}
                    </LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
