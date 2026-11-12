import { NATIVE_TOOLS, type ConfigField, type HarnessProfile, type ToolStyle } from '@agent-platform/plugin-sdk';
import { SUMMARY_LABELS, type SummaryFormat } from './answer-style';

/**
 * The settings every harness of this platform offers, and what they mean, in one place so the built-in harnesses behave
 * the same and a plugin author can copy them. Every value is checked by the server against these rules before it is saved.
 */
type Config = Readonly<Record<string, string | number | boolean | string[] | undefined>>;

const TOOL_LABEL: Record<(typeof NATIVE_TOOLS)[number], { label: string; hint: string }> = {
    list_files: { label: 'List files', hint: 'See a folder’s contents.' },
    read_file: { label: 'Read files', hint: 'Read a file or a slice of it.' },
    search: { label: 'Search text', hint: 'Regular-expression search in files.' },
    find_files: { label: 'Find files', hint: 'Find files by name.' },
    write_file: { label: 'Create files', hint: 'Create or overwrite a file.' },
    replace_in_file: { label: 'Edit files', hint: 'Replace one exact piece of text.' },
    delete_file: { label: 'Delete files', hint: 'Delete one file.' },
    move_file: { label: 'Move files', hint: 'Move or rename a file.' },
    run_command: { label: 'Run commands', hint: 'A shell: tests, builds, formatters.' },
    git_status: { label: 'Check changes', hint: 'See which files changed (read-only).' },
    git_diff: { label: 'Review own diff', hint: 'See the changes made so far (read-only).' },
    todo_write: { label: 'Keep a plan', hint: 'A live checklist shown in the session.' },
};

export const TOOL_OPTIONS = NATIVE_TOOLS.map((name) => ({ value: name, label: TOOL_LABEL[name].label, hint: TOOL_LABEL[name].hint }));

export const LANGUAGES = [
    { value: 'auto', label: 'Same as the ticket' },
    { value: 'English', label: 'English' },
    { value: 'French', label: 'Français' },
    { value: 'German', label: 'Deutsch' },
    { value: 'Spanish', label: 'Español' },
    { value: 'Italian', label: 'Italiano' },
    { value: 'Portuguese', label: 'Português' },
    { value: 'Dutch', label: 'Nederlands' },
];

export const SUMMARY_FORMATS = SUMMARY_LABELS;
export type { SummaryFormat };

/** Settings shared by every harness, grouped for the form. `style` harnesses fix their own tool style, so they do not offer it. */
export function commonFields(options: { toolStyle?: boolean } = {}): ConfigField[] {
    return [
        ...(options.toolStyle
            ? ([
                  {
                      type: 'select',
                      group: 'Tools',
                      key: 'toolStyle',
                      label: 'Tool names',
                      help: 'The vocabulary the model sees for the same confined tools. Pick the one your model knows best.',
                      default: 'native',
                      options: [
                          { value: 'native', label: 'Platform names (read_file, replace_in_file…)' },
                          { value: 'claude', label: 'Claude Code names (Read, Edit, Bash…)' },
                          { value: 'opencode', label: 'OpenCode names (read, edit, bash…)' },
                          { value: 'vscode', label: 'VS Code agent names (read_file, replace_string_in_file…)' },
                      ],
                  },
              ] satisfies ConfigField[])
            : []),
        {
            type: 'multiselect',
            group: 'Tools',
            key: 'tools',
            label: 'Tools it gets',
            help: 'A project’s toolbox setting can narrow this further; the stricter side wins. Reviews and triage never get file-changing tools.',
            default: [...NATIVE_TOOLS],
            options: TOOL_OPTIONS,
            minItems: 1,
        },
        {
            type: 'select',
            group: 'Behaviour',
            key: 'reflection',
            label: 'Reflection',
            help: 'How much of the agent’s thinking to record in the session. “Provider setting” keeps what the AI provider says.',
            default: 'provider',
            options: [
                { value: 'provider', label: 'Provider setting' },
                { value: 'auto', label: 'Auto · a small model decides' },
                { value: 'brief', label: 'Brief · a one-line thought per step' },
                { value: 'full', label: 'Full · all recorded reasoning' },
                { value: 'off', label: 'Off · answer only' },
            ],
        },
        {
            type: 'select',
            group: 'Answers',
            key: 'language',
            label: 'Language of its messages',
            help: 'Its messages and summary. Code, identifiers and file names are never translated.',
            default: 'auto',
            options: LANGUAGES,
        },
        {
            type: 'select',
            group: 'Answers',
            key: 'summaryFormat',
            label: 'Final summary',
            help: 'How long and how structured the closing answer is. “Fits the task” is the default: short for a small change, no empty headings.',
            default: 'adaptive',
            options: [...SUMMARY_FORMATS],
        },
        {
            type: 'toggle',
            group: 'Answers',
            key: 'diagrams',
            label: 'Allow diagrams',
            help: 'Lets it add a Mermaid diagram, but only when structure is the point; most answers get none.',
            default: true,
        },
        {
            type: 'toggle',
            group: 'Answers',
            key: 'htmlApps',
            label: 'Allow small interactive demos',
            help: 'Lets it add a self-contained HTML demo (sandboxed, no network), but only when seeing it beats reading it.',
            default: true,
        },
        {
            type: 'list',
            group: 'Instructions',
            key: 'extraRules',
            label: 'Extra rules',
            help: 'One rule per entry, added to the prompt as a list. Short and specific works best.',
            maxItems: 20,
            itemMaxLength: 300,
        },
        {
            type: 'text',
            group: 'Instructions',
            key: 'instructions',
            label: 'Additional instructions',
            multiline: true,
            maxLength: 20000,
            help: 'Free text appended to the prompt for every job: house style, review expectations, framework notes…',
        },
    ];
}

export const configString = (config: Config, key: string): string => (typeof config[key] === 'string' ? (config[key] as string) : '');
export const configList = (config: Config, key: string): string[] => (Array.isArray(config[key]) ? (config[key] as string[]) : []);

/** The lines that follow from the common settings, appended to any harness prompt. Empty when nothing is set. */
export function commonPromptTail(config: Config): string {
    const parts: string[] = [];
    const language = configString(config, 'language');
    if (language && language !== 'auto') parts.push(`Write your messages and your final summary in ${language}. Keep code, identifiers, file names and commit text as they are.`);
    else if (language === 'auto') parts.push('Write your messages and your final summary in the language of the ticket.');
    const rules = configList(config, 'extraRules').map((rule) => rule.trim()).filter(Boolean);
    if (rules.length) parts.push(`Additional rules from the operator:\n${rules.map((rule) => `- ${rule}`).join('\n')}`);
    const extra = configString(config, 'instructions').trim();
    if (extra) parts.push(`Additional instructions from the operator:\n${extra}`);
    return parts.join('\n\n');
}

/** What the common settings ask of the run's tools and reflection. A style the harness fixes is passed in. */
export function commonProfile(config: Config, fixedStyle?: ToolStyle): HarnessProfile {
    const style = fixedStyle ?? (['claude', 'opencode', 'vscode'].includes(configString(config, 'toolStyle')) ? (configString(config, 'toolStyle') as ToolStyle) : undefined);
    const chosen = configList(config, 'tools').filter((name) => (NATIVE_TOOLS as readonly string[]).includes(name));
    // All tools chosen (or none stored yet) means no restriction.
    const subset = chosen.length > 0 && chosen.length < NATIVE_TOOLS.length ? chosen : undefined;
    const reflection = configString(config, 'reflection');
    return {
        ...(style ? { toolStyle: style } : {}),
        ...(subset ? { tools: subset } : {}),
        ...(['auto', 'brief', 'full', 'off'].includes(reflection) ? { reflection: reflection as 'auto' | 'brief' | 'full' | 'off' } : {}),
    };
}
