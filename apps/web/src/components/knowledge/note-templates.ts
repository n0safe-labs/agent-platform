/**
 * Body prefills for a new Project note. Nothing is stored: a template only puts its text in the editor, and the page is
 * written like any other note.
 */
export interface NoteTemplate {
    id: string;
    name: string;
    /** One line on what the template is for. */
    description: string;
    body: string;
}

export const NOTE_TEMPLATES: readonly NoteTemplate[] = [
    {
        id: 'runbook',
        name: 'Runbook',
        description: 'How to run or recover something, step by step.',
        body: `# Runbook: <name>

## When to use it
<the alert, the situation, who calls whom>

## Before you start
- Access needed:
- Tools needed:

## Steps
1. 
2. 
3. 

## Verify
<how you know it worked>

## If it goes wrong
<rollback and who to tell>
`,
    },
    {
        id: 'decision',
        name: 'Decision record',
        description: 'A choice and why it was made, so it is not relitigated.',
        body: `# Decision: <what was decided>

- Date:
- Status: proposed | accepted | superseded
- Owners:

## Context
<the problem and the forces at play>

## Decision
<what we chose>

## Alternatives considered
- <option>: <why not>

## Consequences
<what gets easier, what gets harder, what we accept>
`,
    },
    {
        id: 'investigation',
        name: 'Investigation',
        description: 'What was looked into, what was found, what happens next.',
        body: `# Investigation: <question>

- Date:
- Status: open | concluded

## Question
<what we needed to find out>

## What we checked
- <source or experiment>: <result>

## Findings
<what the evidence says>

## Conclusion and next steps
- 
`,
    },
    {
        id: 'conventions',
        name: 'Conventions',
        description: 'Rules a project follows, as short and testable statements.',
        body: `# Conventions: <area>

## Rules
- <rule>: <why, and an example>

## Naming
- 

## Reviews and merges
- 

## Exceptions
<when a rule does not apply, and who can approve it>
`,
    },
];

/** The body of a template by id; empty for an unknown or blank id (a blank page). */
export function templateBodyOf(id: string): string {
    return NOTE_TEMPLATES.find((template) => template.id === id)?.body ?? '';
}
