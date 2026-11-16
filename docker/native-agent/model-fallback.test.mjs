import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelFallbackChain, readModelFallback } from './model-fallback.mjs';

test('readModelFallback parses JSON entries, a comma list, and stays off when unset', () => {
    assert.equal(readModelFallback({}).enabled, false);
    const json = readModelFallback({ AGENT_MODEL_FALLBACKS: JSON.stringify([{ model: 'cheap', baseUrl: 'https://fallback.example/v1/' }, { model: '' }, 'other']) });
    assert.equal(json.enabled, true);
    assert.deepEqual(json.fallbacks, [{ model: 'cheap', baseUrl: 'https://fallback.example/v1' }, { model: 'other' }]);
    const list = readModelFallback({ AGENT_MODEL_FALLBACKS: 'a, b' });
    assert.deepEqual(list.fallbacks.map((entry) => entry.model), ['a', 'b']);
    assert.equal(readModelFallback({ AGENT_MODEL_FALLBACKS: '{bad json' }).enabled, false);
    assert.equal(readModelFallback({ AGENT_MODEL_FALLBACKS: 'a,b', AGENT_MODEL_SWITCHES: '9' }).maxSwitches, 3);
});

test('one switch is recorded once and the run then keeps the fallback', () => {
    const chain = new ModelFallbackChain({ fallbacks: [{ model: 'backup', baseUrl: 'https://b.example/v1' }], clock: () => 7 });
    const first = chain.decide({ model: 'primary', baseUrl: 'https://a.example/v1', step: 3, error: new Error('provider answered 503') });
    assert.equal(first.provider.model, 'backup');
    assert.equal(first.record.from, 'primary');
    assert.match(first.record.reason, /503/);
    assert.equal(chain.decide({ model: 'backup', baseUrl: 'https://b.example/v1', step: 4 }), null, 'the chain is spent after one switch');
    assert.equal(chain.snapshot().switches.length, 1);
    assert.equal(chain.card().tone, 'warning');
    assert.match(chain.card().body, /continued on `backup`/);
});

test('nothing switches during publication or on the wrap-up step', () => {
    const chain = new ModelFallbackChain({ fallbacks: [{ model: 'backup' }] });
    assert.equal(chain.decide({ model: 'primary', publication: true }), null);
    assert.equal(chain.decide({ model: 'primary', lastStep: true }), null);
    assert.equal(chain.any(), false);
    assert.equal(chain.card(), null);
});

test('a fallback identical to the current provider is not a switch', () => {
    const chain = new ModelFallbackChain({ fallbacks: [{ model: 'same' }] });
    assert.equal(chain.decide({ model: 'same' }), null);
    assert.equal(chain.enabled(), true);
});
