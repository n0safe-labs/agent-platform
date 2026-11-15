import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, Notice, SelectField, TextField } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { PRESET_KINDS, WEEKDAYS, cronToPreset, defaultPreset, formatTime, parseTime, presetToCron } from '@/lib/schedules';
import type { Preset, PresetKind } from '@/lib/schedules';

function useDebounced<T>(value: T, ms: number): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}

/** Friendly presets that write the cron, an Advanced field that reads it, and the next five runs (checked by the server). */
export function WhenPicker({ cron, timezone, onChange }: { cron: string; timezone: string; onChange: (cron: string) => void }) {
    const preset = cronToPreset(cron);
    const [advanced, setAdvanced] = useState(() => preset === null);
    const kind: PresetKind = advanced || !preset ? 'advanced' : preset.kind;

    const setPreset = (next: Preset) => onChange(presetToCron(next));
    const switchKind = (value: PresetKind | '') => {
        if (!value) return;
        if (value === 'advanced') return setAdvanced(true);
        setAdvanced(false);
        setPreset(preset?.kind === value ? preset : defaultPreset(value));
    };

    const debounced = useDebounced({ cron, timezone }, 400);
    const preview = useQuery({ ...orpc.schedules.preview.queryOptions({ input: debounced }), enabled: debounced.cron.trim().length > 0, placeholderData: (previous) => previous });
    const settled = debounced.cron === cron && debounced.timezone === timezone;
    const result = preview.data;

    return (
        <div className="grid gap-4">
            <SelectField label="How often" value={kind} options={PRESET_KINDS} onChange={switchKind} />

            {!advanced && preset ? (
                <div className="grid gap-4 sm:grid-cols-3">
                    {preset.kind === 'weekly' ? (
                        <SelectField label="On" value={preset.day} options={WEEKDAYS.map((label, value) => ({ value, label }))} onChange={(day) => day !== '' && setPreset({ ...preset, day })} />
                    ) : null}
                    {preset.kind === 'monthly' ? (
                        <SelectField label="On day" value={preset.day} options={Array.from({ length: 31 }, (_, index) => ({ value: index + 1, label: String(index + 1) }))} onChange={(day) => day !== '' && setPreset({ ...preset, day })} />
                    ) : null}
                    {preset.kind === 'hourly' ? (
                        <SelectField label="At minute" value={preset.minute} options={[0, 5, 10, 15, 20, 30, 45].map((value) => ({ value, label: `:${String(value).padStart(2, '0')}` }))} onChange={(minute) => minute !== '' && setPreset({ ...preset, minute })} />
                    ) : (
                        <Field label="At" htmlFor="schedule-time">
                            <Input
                                id="schedule-time"
                                type="time"
                                value={formatTime(preset.hour, preset.minute)}
                                onChange={(event) => {
                                    const time = parseTime(event.target.value);
                                    if (time) setPreset({ ...preset, ...time });
                                }}
                            />
                        </Field>
                    )}
                </div>
            ) : (
                <TextField
                    label="Cron expression"
                    hint="minute hour day-of-month month day-of-week, for example 0 9 * * MON-FRI. Aliases like @daily work too. At most every 5 minutes."
                    className="font-mono"
                    spellCheck={false}
                    value={cron}
                    onChange={onChange}
                />
            )}

            {preview.isError ? (
                <Notice tone="err">{preview.error.message}</Notice>
            ) : result ? (
                <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm" aria-live="polite">
                    {result.valid ? <p className="font-medium">{result.description}</p> : <p className="font-medium text-destructive">{result.error}</p>}
                    {result.valid && result.next.length ? (
                        <div className={settled ? '' : 'opacity-60'}>
                            <p className="text-xs text-muted-foreground">Next 5 runs</p>
                            <ul className="mt-1 grid gap-0.5 text-xs sm:grid-cols-2">
                                {result.next.map((iso) => (
                                    <li key={iso}>{new Date(iso).toLocaleString(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short', hour12: false })}</li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
