/**
 * The Labs catalogue: operational consoles that may ship in this app or in a sibling one.
 * Pure data and status helpers so the hub and the sidebar can share the paths without rendering anything.
 */

export interface LabConsole {
    id: string;
    /** Where the console lives once installed. It may be a route this build does not register yet. */
    path: string;
    title: string;
    /** What the console is for, in one sentence. */
    purpose: string;
}

export const LAB_CONSOLES: readonly LabConsole[] = [
    {
        id: 'capacity',
        path: '/capacity',
        title: 'Capacity',
        purpose: 'Worker pools, queue pressure and concurrency limits, so long runs do not starve the platform.',
    },
    {
        id: 'governance',
        path: '/governance',
        title: 'Governance',
        purpose: 'Policy coverage, approvals and exceptions in one audit view.',
    },
    {
        id: 'safety',
        path: '/safety',
        title: 'Safety',
        purpose: 'Guardrails, blocked actions and safety incidents for agent runs.',
    },
    {
        id: 'quality',
        path: '/quality',
        title: 'Quality',
        purpose: 'Review findings, test outcomes and quality trends across jobs.',
    },
    {
        id: 'tool-catalog',
        path: '/tool-catalog',
        title: 'Tool catalogue',
        purpose: 'Every native and platform tool, what it can touch, and which roles are offered it.',
    },
    {
        id: 'workflow-runs',
        path: '/workflow-runs',
        title: 'Workflow runs',
        purpose: 'Start durable workflows and follow their steps, gates, approvals and child jobs.',
    },
];

/** Every path the Labs sidebar entry owns. */
export const LAB_CONSOLE_PATHS = LAB_CONSOLES.map((console) => console.path);

/** A console is installed when this build registers its route. The hub stays honest as consoles ship. */
export function isInstalled(path: string, routes: object): boolean {
    return path in routes;
}
