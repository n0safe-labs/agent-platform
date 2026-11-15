import { RemoteRuntimeAdapter, type RemoteAdapterOptions } from './remote.adapter';

export class KubernetesRuntimeAdapter extends RemoteRuntimeAdapter {
    constructor(options: RemoteAdapterOptions = {}) {
        super('kubernetes', 'Kubernetes', { aliases: ['k8s'], ...options });
    }
}
