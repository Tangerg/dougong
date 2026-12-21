import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type CancellationSignal, createCancellation } from '../src/index';
import { collectGarbage, expectCollected } from '../../../shared/test-support/garbage';

it('rejects asynchronous abort callbacks on both entry paths without losing their rejections', () => {
  const fixture = fileURLToPath(new URL('./fixtures/abort-callbacks.mjs', import.meta.url));
  // An isolated process observes unhandled rejections without failing the test runner.
  const output = execFileSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 5_000 });
  expect(JSON.parse(output)).toEqual({
    results: ['already', 'later'].flatMap((timing) =>
      ['promise', 'decorated', 'thenable', 'throw'].map((kind) => ({
        timing,
        kind,
        calls: 1,
        sameReason: true,
        failureVisible: true,
        thenCalls: kind === 'thenable' ? 1 : 0,
        sameReceiver: true,
      })),
    ),
    unhandled: 0,
  });
});

const SOURCE_KINDS = ['controller', 'composite'] as const;
type SourceKind = (typeof SOURCE_KINDS)[number];

function subscription(source: CancellationSignal) {
  const payload = { calls: 0 };
  const reasons: unknown[] = [];
  const callback = (reason: unknown) => {
    payload.calls++;
    reasons.push(reason);
  };
  const unsubscribe = source.onAbort(callback);
  return {
    unsubscribe,
    reasons,
    references: {
      source: new WeakRef(source),
      callback: new WeakRef(callback),
      payload: new WeakRef(payload),
    },
  };
}

function controllerSubscription(kind: SourceKind) {
  const controller = createCancellation();
  const source =
    kind === 'composite' ? createCancellation(controller.signal).signal : controller.signal;
  return { controller, ...subscription(source) };
}

function abandonedSubscription(kind: SourceKind) {
  return controllerSubscription(kind).references;
}

function retainedUnsubscribe(kind: SourceKind) {
  const { unsubscribe, references, reasons } = controllerSubscription(kind);
  return { unsubscribe, references, reasons };
}

function activeSubscription(source: CancellationSignal) {
  const { references, reasons } = subscription(source);
  return { references, reasons };
}

function expectObservationReleased(
  references: ReturnType<typeof subscription>['references'],
  ...others: ReadonlyArray<readonly [string, WeakRef<object>]>
) {
  return expectCollected({
    callback: references.callback,
    payload: references.payload,
    ...Object.fromEntries(others),
  });
}

describe('abort observation retention', () => {
  it.each(SOURCE_KINDS)('collects abandoned %s observations and their sources', async (kind) => {
    const references = abandonedSubscription(kind);
    await expectObservationReleased(references, ['source', references.source]);
  });

  it.each(SOURCE_KINDS)(
    'retains a %s observation only until its retained handle detaches',
    async (kind) => {
      const fixture = retainedUnsubscribe(kind);
      await collectGarbage();
      expect(fixture.references.source.deref() !== undefined).toBe(true);
      expect(fixture.references.callback.deref() !== undefined).toBe(true);
      expect(fixture.references.payload.deref()?.calls).toBe(0);
      fixture.unsubscribe[Symbol.dispose]();
      fixture.unsubscribe[Symbol.dispose]();
      await expectObservationReleased(fixture.references, ['source', fixture.references.source]);
      expect(typeof fixture.unsubscribe[Symbol.dispose]).toBe('function');
      expect(fixture.reasons).toEqual([]);
    },
  );

  it.each(SOURCE_KINDS)(
    'releases a detached %s observation while the source retains another until abort',
    async (kind) => {
      const { controller, ...removed } = controllerSubscription(kind);
      const active = activeSubscription(removed.references.source.deref()!);
      removed.unsubscribe[Symbol.dispose]();
      await expectObservationReleased(removed.references);
      expect(active.references.payload.deref()?.calls).toBe(0);
      const reason = { requested: true };
      controller.abort(reason);
      controller.abort();
      expect(removed.reasons).toEqual([]);
      expect(active.reasons).toEqual([reason]);
      await expectObservationReleased(active.references);
    },
  );
});

it('publishes one immutable cancellation before delivering reentrant observations', () => {
  const { signal, abort } = createCancellation();
  expect(signal.aborted).toBe(false);
  expect(signal.reason).toBeUndefined();
  expect(signal).not.toHaveProperty('abort');
  expect(Object.isFrozen(signal)).toBe(true);
  expect(() => signal.onAbort(null as never)).toThrow(TypeError);
  signal.throwIfAborted();
  const reasons: unknown[] = [];
  const first = new Error('first');
  signal.onAbort((reason) => {
    reasons.push(reason);
    abort(new Error('later'));
    signal.onAbort((received) => reasons.push(received));
    removed[Symbol.dispose]();
  });
  const removed = signal.onAbort(() => reasons.push('removed'));
  signal.onAbort((reason) => reasons.push(reason));
  abort(first);
  expect(reasons).toEqual([first, first, first]);
  expect(signal.reason).toBe(first);
  expect(signal.aborted).toBe(true);
  expect(() => signal.throwIfAborted()).toThrow(first);
});

it('disconnects every parent on completion, cancellation and failed registration', () => {
  const parent = createCancellation();
  const { signal } = parent;
  const completed = createCancellation(signal);
  completed[Symbol.dispose]();
  completed[Symbol.dispose]();
  expect(() => createCancellation(signal, null as never)).toThrow(TypeError);
  expect(() => createCancellation(signal, new AbortController().signal as never)).toThrow(
    TypeError,
  );
  const other = createCancellation();
  const linked = createCancellation(signal, other.signal);
  other.abort(null);
  expect(linked.signal.aborted).toBe(true);
  expect(linked.signal.reason).toBeNull();
  expect(() => createCancellation(other.signal, null as never)).toThrow(TypeError);
  parent.abort();
  expect(completed.signal.aborted).toBe(false);
  expect(linked.signal.reason).toBeNull();
  expect(parent.signal.reason).toMatchObject({ name: 'AbortError', stack: undefined });
  expect(Object.isFrozen(parent.signal.reason)).toBe(true);
  using early = createCancellation(other.signal, parent.signal);
  expect(early.signal.reason).toBeNull();
});

it('commits every reachable signal before any observer can cancel a competing parent', () => {
  const first = createCancellation();
  const second = createCancellation();
  const observed: unknown[] = [];
  first.signal.onAbort(() => {
    observed.push(join.signal.reason);
    second.abort('later');
  });
  const left = createCancellation(first.signal);
  const right = createCancellation(first.signal);
  const join = createCancellation(second.signal, left.signal, right.signal);
  join.signal.onAbort((reason) => observed.push(reason));
  first.abort('first');
  expect(observed).toEqual(['first', 'first']);
  expect(join.signal.reason).toBe('first');
});

it('propagates a deep cancellation synchronously without depending on call stack size', () => {
  const root = createCancellation();
  let tail = root.signal;
  for (let index = 0; index < 10_000; index++) tail = createCancellation(tail).signal;
  const observed: unknown[] = [];
  tail.onAbort((reason) => observed.push(reason));
  root.abort('cancelled');
  expect(observed).toEqual(['cancelled']);
  expect(tail.reason).toBe(root.signal.reason);
});

it.each(['disposed', 'cancelled'] as const)(
  'releases both directions of a %s cancellation link',
  async (outcome) => {
    function link(parent: CancellationSignal) {
      const other = createCancellation();
      const source = createCancellation(parent, other.signal);
      const reference = new WeakRef(source.signal);
      if (outcome === 'disposed') source[Symbol.dispose]();
      else other.abort();
      return reference;
    }
    function retainChild() {
      const parent = createCancellation();
      const child = createCancellation(parent.signal);
      if (outcome === 'disposed') child[Symbol.dispose]();
      else child.abort();
      return { child, parent: new WeakRef(parent.signal) };
    }
    const parent = createCancellation();
    const retired = retainChild();
    await expectCollected({ child: link(parent.signal), parent: retired.parent });
    expect(parent.signal.aborted).toBe(false);
    expect(retired.child.signal.aborted).toBe(outcome === 'cancelled');
  },
);
