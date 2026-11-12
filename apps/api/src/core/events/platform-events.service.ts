import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';

/** What changed. The dashboard refreshes the matching views live instead of polling or asking for a "sync". */
export type PlatformTopic = 'directory' | 'bot' | 'plugins' | 'policies' | 'access';

export interface PlatformEvent {
    topic: PlatformTopic;
    /** Short, non-sensitive description (shown in logs, never secrets). */
    detail?: string;
    at: string;
}

@Injectable()
export class PlatformEventsService {
    private readonly emitter = new EventEmitter();

    constructor() {
        this.emitter.setMaxListeners(500);
    }

    emit(topic: PlatformTopic, detail?: string): void {
        const event: PlatformEvent = { topic, detail, at: new Date().toISOString() };
        this.emitter.emit('platform', event);
    }

    subscribe(listener: (event: PlatformEvent) => void): () => void {
        this.emitter.on('platform', listener);
        return () => this.emitter.off('platform', listener);
    }
}
