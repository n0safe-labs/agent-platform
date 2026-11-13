import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { FileTextIcon, GlobeIcon, PlugIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { NumberField } from '@/components/typed/number-field';
import { emptyValue, isEmpty, PluginFields, type ConfigValue, type FormValues } from '@/components/platforms/plugin-fields';
import { invalidateRouters, orpc } from '@/lib/api';
import { intervalLabel, isGlobalScope, parseUrlList, webConfig, type KnowledgeKind } from '@/lib/knowledge';
import { cn } from '@/lib/utils';

type Overview = InferContractRouterOutputs<AppContract>['knowledge']['overview'];
export type KnowledgeSource = Overview['sources'][number];
export type KnowledgePlugin = Overview['plugins'][number];
type Config = Record<string, string | number | boolean | string[]>;

const INTERVALS = [0, 1, 6, 24, 72, 168].map((hours) => ({ value: hours, label: intervalLabel(hours) }));
const GLOBAL = 'global';

/** The stored configuration as what the plugin's form holds, filling every setting the person has not touched with its default. */
function formValuesOf(plugin: KnowledgePlugin | undefined, config: Config): FormValues {
    const values: FormValues = {};
    for (const field of plugin?.sourceConfig ?? []) {
        if (field.type === 'secret') continue;
        values[field.key] = (config[field.key] as ConfigValue | undefined) ?? emptyValue(field);
    }
    return values;
}

/** What is saved of a form: empty texts and unset numbers are left out so the plugin's own default applies. */
function configOf(values: FormValues): Config {
    const out: Config = {};
    for (const [key, value] of Object.entries(values)) {
        if (value === null || value === undefined) continue;
        if (typeof value === 'string' && value.trim() === '') continue;
        if (Array.isArray(value) && value.length === 0) continue;
        out[key] = value;
    }
    return out;
}

const text = (config: Config, key: string): string => (typeof config[key] === 'string' ? (config[key] as string) : '');
const num = (config: Config, key: string, fallback: number): number => (typeof config[key] === 'number' ? (config[key] as number) : fallback);

type Step = 'choose' | 'form';

/**
 * Add a source (first choose what kind, then fill in its form) or edit one (kind, scope and plugin are fixed; the rest can change).
 */
export function SourceDialog({ source, plugins, projects, onClose }: { source: KnowledgeSource | null; plugins: KnowledgePlugin[]; projects: Array<{ value: string; label: string }>; onClose: () => void }) {
    const queryClient = useQueryClient();
    const editing = source !== null;
    const [step, setStep] = useState<Step>(editing ? 'form' : 'choose');
    const [kind, setKind] = useState<KnowledgeKind>(source?.kind ?? 'text');
    const [name, setName] = useState(source?.name ?? '');
    const [scope, setScope] = useState(source?.scope ?? GLOBAL);
    const [intervalHours, setIntervalHours] = useState(source?.intervalHours ?? 24);
    const [urlsText, setUrlsText] = useState(source && Array.isArray(source.config.urls) ? (source.config.urls as string[]).join('\n') : '');
    const [sitemap, setSitemap] = useState(source ? text(source.config, 'sitemap') : '');
    const [maxPages, setMaxPages] = useState<number | null>(source ? num(source.config, 'maxPages', 50) : 50);
    const [sameHost, setSameHost] = useState(source ? source.config.sameHost !== false : true);
    const [pluginId, setPluginId] = useState(source?.plugin ?? '');
    const [live, setLive] = useState(source?.live ?? false);
    const plugin = plugins.find((entry) => entry.id === pluginId);
    const [values, setValues] = useState<FormValues>(() => formValuesOf(plugins.find((entry) => entry.id === source?.plugin), source?.config ?? {}));

    const usable = plugins.filter((entry) => entry.enabled);
    const parsed = useMemo(() => parseUrlList(urlsText), [urlsText]);
    const done = () => {
        void invalidateRouters(queryClient, 'knowledge');
        onClose();
    };
    const fail = (error: Error) => toast.error(error.message);
    const create = useMutation(orpc.knowledge.createSource.mutationOptions({ onSuccess: () => { toast.success('Source added'); done(); }, onError: fail }));
    const update = useMutation(orpc.knowledge.updateSource.mutationOptions({ onSuccess: () => { toast.success('Source saved'); done(); }, onError: fail }));

    const pluginMissing = kind === 'plugin' && (!plugin || (plugin.sourceConfig ?? []).some((field) => field.type !== 'toggle' && field.type !== 'secret' && field.required && isEmpty(field, values[field.key])));
    const webMissing = kind === 'web' && (parsed.urls.length === 0 || parsed.invalid.length > 0 || maxPages === null);
    const invalid = !name.trim() || webMissing || pluginMissing;

    const config = (): Config => (kind === 'web' ? webConfig({ urls: parsed.urls, sitemap, maxPages: maxPages ?? 50, sameHost }) : kind === 'plugin' ? configOf(values) : {});
    const save = () => {
        if (source) update.mutate({ id: source.id, name: name.trim(), config: config(), intervalHours, ...(kind === 'plugin' && plugin?.modes.includes('live') ? { live } : {}) });
        else create.mutate({ scope, name: name.trim(), kind, ...(kind === 'plugin' ? { plugin: pluginId } : {}), config: config(), intervalHours: kind === 'text' ? 0 : intervalHours, live: kind === 'plugin' && live });
    };

    const choose = (next: KnowledgeKind) => {
        setKind(next);
        setStep('form');
    };
    const pick = (id: string) => {
        setPluginId(id);
        const chosen = plugins.find((entry) => entry.id === id);
        setValues(formValuesOf(chosen, {}));
        setLive(chosen ? !chosen.modes.includes('index') : false);
        if (chosen && !name.trim()) setName(chosen.name);
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{source ? `Edit “${source.name}”` : 'Add a source'}</DialogTitle>
                    <DialogDescription>{step === 'choose' ? 'Where should agents find the knowledge?' : 'Agents search every enabled source they may read.'}</DialogDescription>
                </DialogHeader>

                {step === 'choose' ? (
                    <div className="grid gap-3">
                        <Choice icon={<FileTextIcon />} title="Write pages by hand" description="Notes, runbooks, conventions: type or paste them here." onClick={() => choose('text')} />
                        <Choice icon={<GlobeIcon />} title="Website" description="Read the pages of a documentation site and keep them up to date." onClick={() => choose('web')} />
                        <Choice icon={<PlugIcon />} title="From a plugin" description="A wiki, a runbook repository or a ticket archive connected by a knowledge plugin." onClick={() => choose('plugin')} />
                    </div>
                ) : (
                    <div className="grid gap-5">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <TextField label="Name" value={name} maxLength={80} placeholder={kind === 'web' ? 'Product docs' : kind === 'text' ? 'Team conventions' : 'Engineering wiki'} onChange={setName} />
                            <SelectField label="Who can search it" value={scope} disabled={editing} options={[{ value: GLOBAL, label: 'Everyone (organisation)' }, ...projects]} onChange={(next) => setScope(next || GLOBAL)} hint={isGlobalScope(scope) ? 'Agents on every project may read it.' : 'Only agents working on this project may read it.'} />
                        </div>

                        {kind === 'text' ? <p className="text-sm text-muted-foreground">You add the pages after the source exists.</p> : null}

                        {kind === 'web' ? (
                            <div className="grid gap-4">
                                <Field label="Addresses to read" hint="One per line. Each page and the pages it links to (on the same site) are read." error={parsed.invalid.length ? `Not a web address: ${parsed.invalid.slice(0, 3).join(', ')}${parsed.invalid.length > 3 ? '…' : ''}` : undefined} htmlFor="knowledge-urls">
                                    <Textarea id="knowledge-urls" rows={4} className="font-mono text-xs" placeholder="https://docs.example.com/" value={urlsText} onChange={(event) => setUrlsText(event.target.value)} aria-invalid={parsed.invalid.length > 0} />
                                </Field>
                                <TextField label="Sitemap (optional)" type="url" placeholder="https://docs.example.com/sitemap.xml" value={sitemap} onChange={setSitemap} hint="When there is one, it lists the pages directly." />
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <NumberField label="Most pages to read" value={maxPages} onChange={setMaxPages} min={1} max={2000} unit="pages" />
                                    <SwitchField checked={sameHost} onChange={setSameHost} label="Stay on the same site" hint="Do not follow links to other websites." />
                                </div>
                            </div>
                        ) : null}

                        {kind === 'plugin' ? (
                            usable.length === 0 ? (
                                <Notice tone="warn" title="No knowledge plugin is installed">
                                    A knowledge plugin connects a wiki or an archive. Install or turn one on under <a href="/plugins" className="underline underline-offset-4">Integrations</a>.
                                </Notice>
                            ) : (
                                <div className="grid gap-4">
                                    <SelectField label="Plugin" value={pluginId} disabled={editing} placeholder="Choose a plugin" options={usable.map((entry) => ({ value: entry.id, label: entry.ready ? entry.name : `${entry.name} (not ready)` }))} onChange={pick} hint={plugin?.description} />
                                    {plugin && !plugin.ready ? <Notice tone="warn" title={`${plugin.name} is not ready`}>Finish its settings under <a href="/plugins" className="underline underline-offset-4">Integrations</a> first.</Notice> : null}
                                    {plugin && plugin.sourceConfig.length ? (
                                        <PluginFields plugin={{ id: plugin.id, fields: plugin.sourceConfig, secrets: {} }} values={values} set={(key, value) => setValues((current) => ({ ...current, [key]: value }))} errors={{}} secrets={{}} setSecrets={() => undefined} replacing={{}} setReplacing={() => undefined} onClearSecret={() => undefined} clearing={false} />
                                    ) : null}
                                    {plugin?.modes.includes('live') ? (
                                        <SwitchField checked={live} onChange={setLive} disabled={!plugin.modes.includes('index')} label="Live: look things up when asked" hint={plugin.modes.includes('index') ? 'Nothing is copied here; the plugin is asked each time an agent searches. Off keeps an indexed copy.' : 'This plugin only works live.'} />
                                    ) : null}
                                </div>
                            )
                        ) : null}

                        {kind !== 'text' && !(kind === 'plugin' && live) ? (
                            <SelectField label="Keep it up to date" value={intervalHours} options={INTERVALS} onChange={(next) => setIntervalHours(next === '' ? 24 : next)} hint="How often the source is read again. You can always press Sync now." />
                        ) : null}
                    </div>
                )}

                <DialogFooter>
                    {step === 'form' && !editing ? <Button variant="ghost" onClick={() => setStep('choose')}>Back</Button> : <Button variant="ghost" onClick={onClose}>Cancel</Button>}
                    {step === 'form' ? <LoadingButton disabled={invalid} loading={create.isPending || update.isPending} onClick={save}>{editing ? 'Save' : 'Add source'}</LoadingButton> : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Choice({ icon, title, description, onClick }: { icon: ReactNode; title: string; description: string; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className={cn('flex items-start gap-3 rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary/60 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring')}>
            <span className="mt-0.5 text-muted-foreground [&_svg]:size-5">{icon}</span>
            <span className="grid gap-0.5">
                <span className="font-medium">{title}</span>
                <span className="text-sm text-muted-foreground">{description}</span>
            </span>
        </button>
    );
}

/** Used by the page to know whether the plugin list has anything to offer. */
export function useKnowledgeProjects(): Array<{ value: string; label: string }> {
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    return (scopes.data?.scopes ?? []).map((scope) => ({ value: `${scope.platform}:${scope.id}`, label: `${scope.platformName} · ${scope.label}` }));
}
