import { describe, expect, it, vi } from 'vitest';
import { Lifetime } from '../src/lifetime/lifetime';
import { EventHub } from '../src/events/event-hub';
import { createHost } from '../src/execution/host';
import { installPlugin } from '../../../shared/test-support/plugins';

const createLifetime = () => new Lifetime({ label: 'diagnostic-owner', report: () => undefined });

describe('Lifetime diagnostic projections', () => {
  it('reads direct resource membership and keeps historical counts immutable', async () => {
    const lifetime = createLifetime();
    const events = new EventHub();
    const first = events.stage('notice', () => undefined, lifetime);
    events.stage('notice', () => undefined, lifetime);
    const interrupt = lifetime.interrupt(() => undefined);
    lifetime.publish();
    const before = lifetime.snapshot();
    expect(before.interrupts).toBe(1);
    interrupt[Symbol.dispose]();
    expect(lifetime.snapshot().interrupts).toBe(0);
    expect(before.interrupts).toBe(1);
    expect(before.publications).toBe(2);
    first[Symbol.dispose]();
    first[Symbol.dispose]();
    expect(lifetime.snapshot().publications).toBe(1);
    expect(before.publications).toBe(2);
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.children)).toBe(true);
    expect(Object.isFrozen(before.unresolved)).toBe(true);
    await lifetime.stop();
    expect(lifetime.snapshot()).toMatchObject({ phase: 'disposed', publications: 0 });
  });

  it('projects each owned child even when descriptive labels are equal', async () => {
    const lifetime = createLifetime();
    const first = lifetime.child('session');
    first.defer(() => undefined);
    lifetime.child('session');
    expect(lifetime.snapshot().children.map((child) => [child.label, child.cleanups])).toEqual([
      ['session', 1],
      ['session', 0],
    ]);
    await first[Symbol.asyncDispose]();
    const snapshot = lifetime.snapshot();
    await first[Symbol.asyncDispose]();
    expect(lifetime.snapshot()).toEqual(snapshot);
    expect(snapshot.children.map((child) => [child.label, child.cleanups])).toEqual([
      ['session', 0],
    ]);
    await lifetime.stop();
    expect(lifetime.snapshot().children).toEqual([]);
  });

  it('exposes a failed child cleanup to its release observer before it returns', async () => {
    const readFailures = () => root.snapshot().children[0]!.unresolved;
    const observed: string[] = [];
    const root: Lifetime = new Lifetime({
      label: 'root',
      report() {},
      unjoinedFailure(failure) {
        failure.record();
        observed.push(...readFailures().map(({ error }) => error.message));
      },
    });
    const cleanup = root.child('worker').defer(() => {
      throw new Error('could not release');
    });
    const before = readFailures();
    await expect(cleanup[Symbol.asyncDispose]()).rejects.toThrow('could not release');
    expect(observed).toEqual(['could not release']);
    expect(before).toEqual([]);
    await expect(root.stop()).rejects.toBeInstanceOf(AggregateError);
    expect(readFailures()).toHaveLength(1);
  });
});

it('preserves the original child publication failure at its owner without a second withdrawal', async () => {
  const root = createLifetime();
  const child = root.resolveOwner(root.child('child'));
  const original = new Error('cannot withdraw');
  const withdraw = vi.fn<() => never>(() => {
    throw original;
  });
  child.stage(() => ({
    handle: Object.freeze({}),
    publish() {},
    [Symbol.dispose]() {
      withdraw();
    },
  }));
  root.publish();
  const failure = await root.stop().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors[0].errors[0]).toBe(original);
  expect(root.snapshot().children[0]).toMatchObject({
    phase: 'quarantined',
    publications: 1,
    unresolved: [{ kind: 'publication', error: { message: original.message } }],
  });
  expect(withdraw).toHaveBeenCalledOnce();
});

it('removes a finished child before publishing its terminal diagnostics', async () => {
  let close!: () => Promise<void>;
  await using host = createHost();
  await installPlugin(host, {
    name: 'owner',
    setup({ lifetime }) {
      close = lifetime.child('session')[Symbol.asyncDispose];
    },
  });
  await host.start();
  const phases: Array<string | undefined> = [];
  using _subscription = host.diagnostics.subscribe(() => {
    phases.push(host.diagnostics.get().installations[0]?.lifetime?.children[0]?.phase);
  });
  await close();
  expect(phases).toEqual(['disposing', undefined]);
});
