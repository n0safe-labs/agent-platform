import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@/components/app/kit';

/** Just enough of the Web Speech API; TypeScript's DOM library does not ship it. */
interface SpeechAlternative {
    transcript: string;
}
interface SpeechResult {
    readonly isFinal: boolean;
    readonly length: number;
    [index: number]: SpeechAlternative;
}
interface SpeechResultList {
    readonly length: number;
    [index: number]: SpeechResult;
}
interface SpeechResultEvent {
    resultIndex: number;
    results: SpeechResultList;
}
interface SpeechErrorEvent {
    error?: string;
}
interface SpeechRecognition {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    maxAlternatives: number;
    onresult: ((event: SpeechResultEvent) => void) | null;
    onerror: ((event: SpeechErrorEvent) => void) | null;
    onend: (() => void) | null;
    start: () => void;
    stop: () => void;
    abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognition;

function speechCtor(): SpeechRecognitionCtor | null {
    if (typeof window === 'undefined') return null;
    const scope = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** Whether this browser can dictate; checked on mount, never during render. */
export const dictationSupported = (): boolean => Boolean(speechCtor());

/**
 * Dictation through the Web Speech API. Recognized text is handed to `onText` once per phrase; browsers without it never show a
 * button. Nothing is recorded by the app: the browser does the listening.
 */
export function useDictation(onText: (text: string) => void) {
    const [supported, setSupported] = useState(false);
    const [listening, setListening] = useState(false);
    const recognition = useRef<SpeechRecognition | null>(null);
    const handler = useRef(onText);
    useEffect(() => {
        handler.current = onText;
    }, [onText]);
    useEffect(() => {
        setSupported(dictationSupported());
        return () => recognition.current?.abort();
    }, []);
    const stop = useCallback(() => recognition.current?.stop(), []);
    const start = useCallback(() => {
        const Ctor = speechCtor();
        if (!Ctor) return;
        recognition.current?.abort();
        const node = new Ctor();
        node.lang = typeof navigator === 'undefined' ? 'en-US' : navigator.language || 'en-US';
        node.continuous = false;
        node.interimResults = false;
        node.maxAlternatives = 1;
        node.onresult = (event) => {
            let text = '';
            for (let index = event.resultIndex; index < event.results.length; index++) {
                const result = event.results[index];
                if (result?.isFinal) text += result[0]?.transcript ?? '';
            }
            const clean = text.trim();
            if (clean) handler.current(clean);
        };
        node.onerror = (event) => {
            if (event.error === 'aborted') return;
            const blocked = event.error === 'not-allowed' || event.error === 'service-not-allowed';
            toast.error(blocked ? 'Microphone access was blocked' : 'Could not hear anything: try again');
        };
        node.onend = () => {
            recognition.current = null;
            setListening(false);
        };
        recognition.current = node;
        try {
            node.start();
            setListening(true);
        } catch {
            recognition.current = null;
            setListening(false);
            toast.error('Could not start dictation');
        }
    }, []);
    const toggle = useCallback(() => {
        if (listening) stop();
        else start();
    }, [listening, start, stop]);
    return { supported, listening, toggle };
}
