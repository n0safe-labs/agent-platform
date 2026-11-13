import { useEffect, useState } from 'react';
import { InfoIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { LoadingButton, StatusBadge } from '@/components/app/kit';
import { dependencyHint, formatValue, isOwnValue, provenanceLabel, validateDraft, valuesEqual, type SettingValue, type SettingView } from '@/lib/settings';
import { SettingControl } from './setting-control';

export function SettingRow({ setting, scope, projectTitle, canEdit, saving, serverError, onSave, onReset }: {
    setting: SettingView;
    scope: string;
    projectTitle?: string | null;
    canEdit: boolean;
    saving: boolean;
    serverError?: string | null;
    onSave: (value: SettingValue) => void;
    onReset: () => void;
}) {
    const [draft, setDraft] = useState<SettingValue>(setting.value);
    useEffect(() => setDraft(setting.value), [setting.value]);
    const dirty = !valuesEqual(draft, setting.value);
    const problem = dirty ? validateDraft(setting, draft) : null;
    const own = isOwnValue(setting.source, scope);
    const hint = dependencyHint(setting);
    const autosave = setting.type === 'toggle' || setting.type === 'select';
    const commit = (value: SettingValue) => {
        setDraft(value);
        if (!validateDraft(setting, value)) onSave(value);
    };

    return (
        <div id={`setting-${setting.key}`} className="grid gap-3 border-b py-5 last:border-b-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <div className="grid content-start gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium">{setting.label}</h3>
                    <StatusBadge tone={own ? 'info' : 'plain'}>{provenanceLabel(setting.source, scope, projectTitle)}</StatusBadge>
                </div>
                <p className="text-sm text-muted-foreground">{setting.help}</p>
                {hint ? (
                    <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                        <InfoIcon className="size-3.5" aria-hidden="true" /> {hint}
                    </p>
                ) : null}
                {setting.env ? (
                    <p className="text-xs text-muted-foreground">
                        Default from <Badge variant="outline" className="font-mono">{setting.env}</Badge>
                        {setting.envSet ? '' : ' (not set)'}
                    </p>
                ) : null}
                {setting.updatedBy && own ? <p className="text-xs text-muted-foreground">Last changed by {setting.updatedBy}</p> : null}
            </div>
            <div className="grid content-start gap-2">
                <div className={own ? '' : 'opacity-70'}>
                    <SettingControl setting={setting} value={draft} onChange={setDraft} disabled={!canEdit || saving} commit={commit} />
                </div>
                {problem || serverError ? <p className="text-xs text-destructive" role="alert">{problem ?? serverError}</p> : null}
                {setting.optionsError ? <p className="text-xs text-amber-600 dark:text-amber-400">{setting.optionsError}</p> : null}
                {!own && scope !== 'global' ? <p className="text-xs text-muted-foreground">Inherited: {formatValue(setting, setting.value)}. Change it to override for this project.</p> : null}
                {canEdit ? (
                    <div className="flex items-center gap-2">
                        {dirty && !autosave ? (
                            <>
                                <LoadingButton size="sm" loading={saving} disabled={Boolean(problem)} onClick={() => onSave(draft)}>
                                    Save
                                </LoadingButton>
                                <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(setting.value)}>
                                    Cancel
                                </Button>
                            </>
                        ) : null}
                        {own && !dirty ? (
                            <Button size="sm" variant="ghost" disabled={saving} onClick={onReset}>
                                Reset to {formatValue(setting, setting.inherited.value)}
                            </Button>
                        ) : null}
                        {saving ? <span className="text-xs text-muted-foreground">Saving…</span> : null}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
