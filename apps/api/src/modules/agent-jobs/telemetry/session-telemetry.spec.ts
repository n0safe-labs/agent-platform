import { describe, expect, it } from 'vitest';
import { LatencyGuard } from './latency-budget';
import { SessionTelemetry, boundedAttributes, type TelemetryEvent } from './session-telemetry';

function harness(options: { budgets?: ConstructorParameters<typeof SessionTelemetry>[0]['budgets'] } = {}) {
    const events: TelemetryEvent[] = [];
    let clock = 1_000;
    const telemetry = new SessionTelemetry({
        emit: (event) => {
            events.push(event);
        },
        now: () => clock,
        random: () => 0.5,
        ...(options.budgets ? { budgets: options.budgets } : {}),
    });
    return { events, telemetry, advance: (ms: number) => (clock += ms), spans: () => events.filter((event) => event.type === 'span') };
}

describe('SessionTelemetry spans', () => {
    it('emits one span event per model call and per tool call', async () => {
        const { telemetry, advance, spans } = harness();
        telemetry.modelStarted();
        advance(120);
        await telemetry.modelEnded();
        telemetry.toolStarted('call-1', 'shell');
        advance(30);
        await telemetry.toolCompleted('call-1', true);
        await telemetry.finish();

        const [model, tool] = spans();
        expect(model?.payload).toMatchObject({ kind: 'model', name: 'model.call', durationMs: 120, status: 'ok' });
        expect(tool?.payload).toMatchObject({ kind: 'tool', name: 'tool.call', durationMs: 30, status: 'error' });
        expect(tool?.payload?.attributes).toMatchObject({ toolName: 'shell', toolCallId: 'call-1', isError: true });
        expect(model?.payload?.traceId).toBe(tool?.payload?.traceId);
        expect(tool?.payload?.parentSpanId).toBeTruthy();
    });

    it('redacts and caps attribute text before it reaches an event', () => {
        const attributes = boundedAttributes({ toolName: 'ghp_abcdefghijklmnopqrstuvwxyz0123', huge: 'x'.repeat(5_000) });
        expect(attributes.toolName).toBe('[redacted]');
        expect(String(attributes.huge)).toHaveLength(200);
    });

    it('closes a tool left open as an abandoned error span', async () => {
        const { telemetry, spans } = harness();
        telemetry.toolStarted('call-1', 'shell');
        await telemetry.finish();
        expect(spans()[0]?.payload).toMatchObject({ kind: 'tool', status: 'error', attributes: { abandoned: true } });
    });

    it('never throws when the event sink rejects', async () => {
        const telemetry = new SessionTelemetry({ emit: () => Promise.reject(new Error('db down')) });
        telemetry.modelStarted();
        await expect(telemetry.modelEnded()).resolves.toBeUndefined();
        await expect(telemetry.finish()).resolves.toBeUndefined();
    });
});

describe('SessionTelemetry budget decisions', () => {
    it('flags a model overrun with its overrun and stops further model calls', async () => {
        const { telemetry, advance, events } = harness({ budgets: { model: { 'model.call': 100 } } });
        telemetry.modelStarted();
        advance(500);
        await telemetry.modelEnded();

        const budget = events.filter((event) => event.type === 'budget');
        expect(budget).toHaveLength(1);
        expect(budget[0]?.payload).toMatchObject({ dimension: 'model', key: 'model.call', budgetMs: 100, durationMs: 500, overrunMs: 400, action: 'stop' });
        expect(telemetry.canStartModelCall).toBe(false);
    });

    it('reports each dimension key once even when it keeps overrunning', async () => {
        const { telemetry, advance, events } = harness({ budgets: { model: { 'model.call': 100 } } });
        for (let call = 0; call < 3; call += 1) {
            telemetry.modelStarted();
            advance(500);
            await telemetry.modelEnded();
        }
        const budget = events.filter((event) => event.type === 'budget');
        expect(budget).toHaveLength(1);
        expect(budget[0]?.payload?.totalOverrunMs).toBe(400);
    });

    it('flags a slow tool but never stops on it', async () => {
        const { telemetry, advance, events } = harness({ budgets: { tool: { shell: 100 } } });
        telemetry.toolStarted('call-1', 'shell');
        advance(250);
        await telemetry.toolCompleted('call-1');

        expect(events.find((event) => event.type === 'budget')?.payload).toMatchObject({ dimension: 'tool', key: 'shell', overrunMs: 150, action: 'flag' });
        expect(telemetry.canStartModelCall).toBe(true);
    });

    it('keeps the whole overrun on the guard', () => {
        const guard = new LatencyGuard({ default: 10 });
        expect(guard.record({ durationMs: 25, tool: 'shell' })).toHaveLength(1);
        expect(guard.record({ durationMs: 40, tool: 'shell' })).toHaveLength(0);
        expect(guard.record({ durationMs: 15, tool: 'grep' })).toHaveLength(1);
        expect(guard.totalOverrunMs).toBe(15 + 30 + 5);
    });
});
