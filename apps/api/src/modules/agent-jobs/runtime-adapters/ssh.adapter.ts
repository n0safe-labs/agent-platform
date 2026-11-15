import { RemoteRuntimeAdapter, type RemoteAdapterOptions } from './remote.adapter';

export class SshRuntimeAdapter extends RemoteRuntimeAdapter {
    constructor(options: RemoteAdapterOptions = {}) {
        super('ssh', 'SSH', { aliases: ['openssh'], ...options });
    }
}
