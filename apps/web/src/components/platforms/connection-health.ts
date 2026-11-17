/** The one-line connection verdict for a platform row. Pure so the rules can be checked without rendering. */
export type HealthTone = 'ok' | 'err' | 'warn' | 'plain';

export interface ConnectionFacts {
    enabled: boolean;
    configured: boolean;
    warnings: readonly string[];
    statusError: string | null;
    healthError: string | null;
    auth: { ok: boolean; message: string } | null | undefined;
    gapPermissions: readonly string[];
}

export function connectionState(facts: ConnectionFacts): { tone: HealthTone; label: string; detail?: string } {
    if (!facts.enabled) return { tone: 'plain', label: 'Off' };
    if (facts.statusError) return { tone: 'err', label: 'Not readable', detail: facts.statusError };
    if (!facts.configured) return { tone: 'warn', label: 'Not configured', detail: 'No bot is connected yet.' };
    if (facts.healthError) return { tone: 'plain', label: 'Health not reported', detail: facts.healthError };
    if (facts.auth && !facts.auth.ok) return { tone: 'err', label: 'Not authenticated', detail: facts.auth.message };
    if (facts.warnings.length) return { tone: 'warn', label: 'Needs attention', detail: facts.warnings[0] };
    if (facts.gapPermissions.length) return { tone: 'warn', label: 'Missing grants', detail: facts.gapPermissions.join(', ') };
    if (!facts.auth) return { tone: 'plain', label: 'Not reported' };
    return { tone: 'ok', label: 'Connected', detail: facts.auth.message };
}

/** "Connect" until a bot exists, then "Configure": one primary thing to press per platform. */
export function primaryLabel(platform: { enabled: boolean; configured: boolean }): 'Connect' | 'Configure' {
    return platform.enabled && platform.configured ? 'Configure' : 'Connect';
}
