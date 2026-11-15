import { TextField } from '@/components/app/kit';
import { readHeader, type McpInputField } from '@/lib/mcp-schema';

/**
 * One field per input the server's schema declares. Values land in the project's header map, so a schema
 * input is the same credential as a raw `Name: value` line, just typed and checked.
 */
export function RequiredInputs({ inputs, headers, onChange }: {
    inputs: McpInputField[];
    headers: Record<string, string> | undefined;
    onChange: (key: string, value: string) => void;
}) {
    return (
        <div className="grid gap-3 sm:grid-cols-2">
            {inputs.map((input) => (
                <TextField
                    key={input.key}
                    label={
                        <span>
                            {input.label}
                            {input.required ? <span className="text-destructive" aria-hidden="true"> *</span> : null}
                            {input.secret ? <span className="ml-1.5 text-xs font-normal text-warning">secret</span> : null}
                        </span>
                    }
                    type={input.secret ? 'password' : 'text'}
                    autoComplete={input.secret ? 'new-password' : 'off'}
                    spellCheck={false}
                    value={readHeader(headers, input.key)}
                    placeholder={input.placeholder || input.key}
                    aria-required={input.required}
                    onChange={(value) => onChange(input.key, value)}
                />
            ))}
        </div>
    );
}
