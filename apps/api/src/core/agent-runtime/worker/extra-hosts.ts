/**
 * `AGENT_WORKER_EXTRA_HOSTS` -> entries for a worker's hosts file. Each is `name:ip`, where the ip may be Docker's special
 * `host-gateway` (the machine running Docker). Anything that does not look like that is dropped, so a typo in the setting can
 * neither break worker creation nor smuggle an option into it.
 */
const ENTRY = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:(host-gateway|[0-9a-fA-F.:]{2,45})$/;

export function parseExtraHosts(setting: string): string[] {
    return [...new Set(setting.split(',').map((entry) => entry.trim()).filter((entry) => ENTRY.test(entry)))];
}
