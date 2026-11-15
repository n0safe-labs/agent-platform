import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircleIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { LoadingButton, SwitchField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import {
    MCP_SCHEMA_KIND,
    MCP_SCHEMA_MAX_INPUTS,
    MCP_SCHEMA_SCOPE,
    looksSecret,
    schemaDocumentData,
    schemaProblems,
    type McpInputField,
    type McpInputSchema,
} from '@/lib/mcp-schema';

const BLANK: McpInputField = { key: '', label: '', required: true, secret: false, placeholder: '' };

/**
 * Edits the required-input schema of one server as a new versioned document. The document holds names and
 * labels only: values stay in the project policy.
 */
export function SchemaEditorDialog({ server, schema, onClose }: { server: { id: string; name: string }; schema: McpInputSchema; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [inputs, setInputs] = useState<McpInputField[]>(schema.inputs.map((input) => ({ ...input })));
    const problems = schemaProblems({ inputs });
    const save = useMutation(orpc.documents.put.mutationOptions({
        onSuccess: () => {
            toast.success(`Input schema saved for ${server.name}`);
            void invalidateRouters(queryClient, 'documents');
            onClose();
        },
        onError: (error) => toast.error(error.message),
    }));

    const patch = (index: number, value: Partial<McpInputField>) => {
        setInputs((current) => current.map((input, at) => (at === index ? { ...input, ...value } : input)));
    };
    const problemFor = (index: number) => problems.find((problem) => problem.index === index)?.message;

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-2xl">
                <form
                    className="grid gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!problems.length) {
                            save.mutate({ kind: MCP_SCHEMA_KIND, scope: MCP_SCHEMA_SCOPE, key: server.name, data: schemaDocumentData({ inputs }) });
                        }
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>Inputs for {server.name}</DialogTitle>
                        <DialogDescription>
                            One input per header this server expects. Projects render a field for each one; secret fields are password boxes and their values are stored with the project, never here.
                        </DialogDescription>
                    </DialogHeader>

                    {inputs.length ? (
                        <div className="grid gap-2">
                            <div className="hidden grid-cols-[1fr_1fr_auto] gap-2 text-xs text-muted-foreground sm:grid">
                                <span>Header</span>
                                <span>Label</span>
                                <span className="w-24">Behaviour</span>
                            </div>
                            {inputs.map((input, index) => (
                                <div key={index} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_1fr_auto] sm:items-start">
                                    <div className="grid gap-1">
                                        <Input
                                            value={input.key}
                                            placeholder="Authorization"
                                            aria-label={`Header name ${index + 1}`}
                                            aria-invalid={Boolean(problemFor(index))}
                                            onChange={(event) => patch(index, { key: event.target.value })}
                                        />
                                        {problemFor(index) ? <p className="text-xs text-destructive" role="alert">{problemFor(index)}</p> : null}
                                        {!input.secret && looksSecret(input.key) ? <p className="text-xs text-warning">This name usually carries a credential; mark it secret so projects mask it.</p> : null}
                                        <Input
                                            value={input.placeholder}
                                            placeholder="Placeholder, e.g. Bearer …"
                                            aria-label={`Placeholder ${index + 1}`}
                                            onChange={(event) => patch(index, { placeholder: event.target.value })}
                                        />
                                    </div>
                                    <Input
                                        value={input.label}
                                        placeholder={input.key || 'Shown in projects'}
                                        aria-label={`Label ${index + 1}`}
                                        onChange={(event) => patch(index, { label: event.target.value })}
                                    />
                                    <div className="grid gap-2 sm:w-24">
                                        <SwitchField checked={input.required} label="Required" onChange={(required) => patch(index, { required })} />
                                        <SwitchField checked={input.secret} label="Secret" onChange={(secret) => patch(index, { secret })} />
                                        <Button type="button" size="sm" variant="ghost" className="justify-start text-destructive hover:text-destructive" onClick={() => setInputs((current) => current.filter((_, at) => at !== index))}>
                                            <Trash2Icon /> Remove
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">No input yet. A server that needs no header beyond its stored token can stay empty.</p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={inputs.length >= MCP_SCHEMA_MAX_INPUTS} onClick={() => setInputs((current) => [...current, { ...BLANK }])}>
                            <PlusIcon /> Add input
                        </Button>
                        <span className="text-xs text-muted-foreground">{inputs.length} / {MCP_SCHEMA_MAX_INPUTS}</span>
                    </div>

                    {problems.some((problem) => problem.index === -1) ? (
                        <Alert variant="destructive">
                            <AlertCircleIcon />
                            <AlertTitle>Fix the schema</AlertTitle>
                            <AlertDescription>{problems.filter((problem) => problem.index === -1).map((problem) => problem.message).join(' ')}</AlertDescription>
                        </Alert>
                    ) : null}

                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
                        <LoadingButton type="submit" disabled={problems.length > 0} loading={save.isPending}>Save schema</LoadingButton>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
