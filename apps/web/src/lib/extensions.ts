/** Plain-language text for extensions and feature usage. Pure: no React, no network. */

export type ExtensionPermission = 'tools' | 'ui' | 'events' | 'prompt' | 'network';

export const PERMISSION_TITLE: Record<ExtensionPermission, string> = {
    tools: 'Tools',
    ui: 'Dashboard pages',
    events: 'Activity',
    prompt: 'Instructions',
    network: 'Network',
};

/** What granting a permission lets the extension do. `network` names the hosts it asked for. */
export function permissionText(permission: ExtensionPermission, hosts: string[] = []): string {
    switch (permission) {
        case 'tools':
            return 'Give agents extra tools';
        case 'ui':
            return 'Add pages to the dashboard';
        case 'events':
            return 'Hear about jobs and agent activity';
        case 'prompt':
            return 'Add text to what agents are told';
        case 'network':
            return hosts.length ? `Call these hosts: ${hosts.join(', ')}` : 'Call other servers on the network';
    }
}

const KNOWN_FEATURES: Record<string, string> = {
    knowledge_search: 'Knowledge search',
    knowledge_read: 'Reading a knowledge page',
    capability_request: 'Asking for more access',
    web_fetch: 'Reading a web page',
    web_search: 'Searching the web',
    spawn_subagent: 'Starting a sub-agent',
    present: 'Showing a result',
    ask_question: 'Asking a question',
};

const humanise = (text: string) => {
    const spaced = text.replace(/[_-]+/g, ' ').trim();
    return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : text;
};

/** A feature id as people read it: `ext:<plugin>:<tool>` becomes "<plugin> · <tool>". */
export function featureLabel(feature: string): string {
    if (feature.startsWith('ext:')) {
        const [, plugin = '', ...rest] = feature.split(':');
        const tool = rest.join(':');
        return tool ? `${plugin} · ${tool}` : plugin || feature;
    }
    return KNOWN_FEATURES[feature] ?? humanise(feature);
}

/** Height (0 to 1) of each bar of a small chart, relative to the busiest day. A flat zero series stays at 0. */
export function barHeights(values: number[]): number[] {
    const max = Math.max(0, ...values);
    return values.map((value) => (max === 0 ? 0 : value / max));
}

/** Calls and errors as one short phrase. */
export function callsLabel(calls: number, errors: number): string {
    if (calls === 0) return 'No calls in 7 days';
    const base = `${calls} ${calls === 1 ? 'call' : 'calls'}`;
    return errors > 0 ? `${base}, ${errors} failed` : base;
}

export const ROLE_CHOICES: Array<{ value: string; label: string }> = [
    { value: 'admin', label: 'Administrators' },
    { value: 'viewer', label: 'Viewers' },
];

/** Add or remove one value without changing the order of the others. */
export function toggled<T>(list: T[], value: T, on: boolean): T[] {
    const without = list.filter((entry) => entry !== value);
    return on ? [...without, value] : without;
}
