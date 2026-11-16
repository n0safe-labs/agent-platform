import { describe, expect, it } from 'vitest';
import { autoRetryDelayMs, isTransientProviderFailure } from './transient-failure';

describe('transient provider failures', () => {
    it('retries network and 5xx failures', () => {
        for (const message of [
            'The model API answered 503 for model "x"',
            'Cannot reach the model API: EAI_AGAIN',
            'fetch failed',
            'The model API answered 429 for model "x"',
            'Agent turn timed out',
        ]) expect(isTransientProviderFailure(message)).toBe(true);
    });
    it('never retries auth or invalid-model failures', () => {
        for (const message of ['The model API answered 401', '403 forbidden', 'invalid api key', 'invalid model']) expect(isTransientProviderFailure(message)).toBe(false);
        expect(isTransientProviderFailure('git fetch failed: could not find remote ref')).toBe(false);
    });
    it('backs off exponentially to five minutes', () => {
        expect([1, 2, 3, 8].map(autoRetryDelayMs)).toEqual([20_000, 40_000, 80_000, 300_000]);
    });
});
