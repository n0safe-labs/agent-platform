/**
 * Agent Host Protocol (AHP) wire types.
 *
 * Derived from the documented protocol:
 * - handshake: `initialize(channel: 'ahp-root://', protocolVersions[], clientId)`
 * - state: `subscribe(channel)` -> `{ snapshot: { resource, state, fromSeq } }`
 * - sessions: `createSession(channel: 'ahp-session:/<uuid>', provider)`
 * - turns: `dispatchAction(channel: 'ahp-chat:/<cid>', clientSeq, action)`
 * - server pushes actions via `{ method: 'action', params: { channel, action, serverSeq } }`
 *
 * @see https://microsoft.github.io/agent-host-protocol/
 */

export const AHP_ROOT_CHANNEL = 'ahp-root://';

export interface AhpSessionSnapshot {
    resource: string;
    state: unknown;
    fromSeq: number;
}

export interface AhpInitializeResult {
    protocolVersion: string;
    serverSeq: number;
    snapshots: AhpSessionSnapshot[];
    defaultDirectory?: string;
}

export interface AhpActionEnvelope {
    channel: string;
    action: { type: string; [key: string]: unknown };
    serverSeq: number;
}

export interface AhpSessionState {
    lifecycle?: 'creating' | 'ready' | 'failed' | 'disposed';
    defaultChat?: string;
    chats?: Array<{ id: string; uri?: string }>;
    [key: string]: unknown;
}
