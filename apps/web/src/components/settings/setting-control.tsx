import { useState } from 'react';
import { XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { CheckboxGroup, SelectField, SwitchField } from '@/components/app/kit';
import { addListItems, type SettingValue, type SettingView } from '@/lib/settings';

/** The right control for a setting: a select of what exists, a switch, a number with its unit and range, chips, a url. */
export function SettingControl({ setting, value, onChange, disabled, commit }: { setting: SettingView; value: SettingValue; onChange: (value: SettingValue) => void; disabled?: boolean; /** Save right away (switches and selects). */ commit: (value: SettingValue) => void }) {
    const [typed, setTyped] = useState('');
    const options = setting.options ?? [];

    switch (setting.type) {
        case 'toggle':
            return <SwitchField checked={value === true} disabled={disabled} title={setting.label} onChange={(next) => commit(next)} label={value === true ? 'On' : 'Off'} />;
        case 'select':
            return (
                <div className="grid gap-1">
                    <SelectField
                        value={typeof value === 'string' ? value : ''}
                        disabled={disabled}
                        options={options.map((option) => ({ value: option.value, label: option.hint ? `${option.label} · ${option.hint}` : option.label }))}
                        clearLabel={setting.allowEmpty ? 'Automatic' : undefined}
                        placeholder={options.length ? 'Choose…' : 'Nothing to choose from'}
                        onChange={(next) => commit(next)}
                    />
                    {typeof value === 'string' && value !== '' && !options.some((option) => option.value === value) && options.length ? <p className="text-xs text-muted-foreground">Current value “{value}” is not in the list.</p> : null}
                </div>
            );
        case 'multiselect':
            return <CheckboxGroup options={options.map((option) => ({ value: option.value, label: option.hint ? `${option.label} · ${option.hint}` : option.label }))} value={Array.isArray(value) ? value : []} onChange={(next) => (disabled ? undefined : onChange(next))} />;
        case 'number':
            return (
                <div className="flex items-center gap-2">
                    <Input
                        type="number"
                        className="w-40"
                        disabled={disabled}
                        min={setting.number?.min}
                        max={setting.number?.max}
                        step={setting.number?.step}
                        value={typeof value === 'number' && Number.isFinite(value) ? value : ''}
                        onChange={(event) => onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))}
                        aria-label={setting.label}
                    />
                    {setting.number?.unit ? <span className="text-sm text-muted-foreground">{setting.number.unit}</span> : null}
                    {setting.number ? <span className="text-xs text-muted-foreground">({setting.number.min}–{setting.number.max})</span> : null}
                </div>
            );
        case 'list': {
            const items = Array.isArray(value) ? value : [];
            const add = () => {
                if (!typed.trim()) return;
                onChange(addListItems(items, typed));
                setTyped('');
            };
            return (
                <div className="grid gap-2">
                    {items.length ? (
                        <div className="flex flex-wrap gap-1.5">
                            {items.map((item) => (
                                <Badge key={item} variant="secondary" className="gap-1">
                                    {item}
                                    {!disabled ? (
                                        <button type="button" aria-label={`Remove ${item}`} onClick={() => onChange(items.filter((other) => other !== item))}>
                                            <XIcon className="size-3" />
                                        </button>
                                    ) : null}
                                </Badge>
                            ))}
                        </div>
                    ) : (
                        <p className="text-xs text-muted-foreground">Nothing listed.</p>
                    )}
                    {!disabled ? (
                        <Input
                            value={typed}
                            placeholder={setting.list?.itemHint ?? 'Add an entry and press Enter'}
                            onChange={(event) => setTyped(event.target.value)}
                            onBlur={add}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                    event.preventDefault();
                                    add();
                                }
                            }}
                            aria-label={setting.label}
                        />
                    ) : null}
                </div>
            );
        }
        default:
            return <Input type={setting.type === 'url' ? 'url' : 'text'} disabled={disabled} value={typeof value === 'string' ? value : ''} placeholder={setting.type === 'url' ? 'https://…' : undefined} onChange={(event) => onChange(event.target.value)} aria-label={setting.label} />;
    }
}
