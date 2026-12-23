import { describe, expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { extensionPoint } from '../src/contracts/contracts';
import { ContributionRegistry } from '../src/contributions/contribution-registry';
import { ContributionStore } from '../src/contributions/contribution-store';
import { createContributionView } from '../src/contributions/contribution-view';
import { Lifetime } from '../src/lifetime/lifetime';
import { Publications } from '../src/lifetime/publications';

const owner = () => new Lifetime({ label: 'owner', report: () => undefined });

describe('ContributionStore invariants', () => {
  it('commits publication state before notifying reentrant subscribers', async () => {
    let releases = 0;
    const store = new ContributionStore<number>({
      report() {},
      defer: () => false,
      release: () => {
        releases++;
      },
    });
    const lifetime = owner();
    const publications = new Publications();
    const slot = { installation: 'owner', key: 'item' };
    const contribution = store.add(slot, 1, lifetime, publications);
    let subscription!: Disposable;
    subscription = store.subscribe(() => {
      contribution[Symbol.dispose]();
      subscription[Symbol.dispose]();
    });
    publications.commit();
    expect(store.snapshot).toEqual([]);
    expect(releases).toBe(1);
    subscription[Symbol.dispose]();
    await lifetime.stop();
    expect(releases).toBe(1);
  });

  it('keeps a Store for as long as one of its slots is claimed', async () => {
    const registry = new ContributionRegistry(() => undefined);
    const point = extensionPoint<number>('contribution/claimed');
    const lifetime = owner();
    const contributions = registry.scope(lifetime, new Publications(), 'owner');
    const claim = contributions.add(point, 'item', 1);
    const held = registry.store(point.id);
    expect(() => contributions.add(point, 'item', 2)).toThrow('Duplicate contribution');
    expect(registry.store(point.id)).toBe(held);
    claim[Symbol.dispose]();
    expect(registry.store(point.id)).not.toBe(held);
    await lifetime.stop();
  });

  it('detaches a retained Store and its subscriptions from their reporter when sealed', async () => {
    function createRetainedStore() {
      const reporter = { report() {} };
      const store = new ContributionStore<number>({
        defer: () => false,
        release: () => undefined,
        report: reporter.report.bind(reporter),
      });
      const subscription = store.subscribe(() => {});
      store.seal();
      return { store, subscription, reporter: new WeakRef(reporter) };
    }

    const retained = createRetainedStore();
    await expectCollected({ reporter: retained.reporter });
    retained.subscription[Symbol.dispose]();
    expect(retained.store.snapshot).toBeUndefined();
  });
});

it.each(['Error', 'undefined'] as const)(
  'retains a failed %s release when an owned subscription is the last observer',
  async (reason) => {
    const failure = reason === 'Error' ? new Error('Store release failed') : undefined;
    const owner = new Lifetime({ label: 'failed-contribution-retention', report() {} });
    const release = vi.fn<() => void>(() => {
      throw failure;
    });
    const store = new ContributionStore<number>({
      defer: () => false,
      release,
      report() {},
    });
    const view = createContributionView<number>(
      'point',
      owner.bind({
        owner,
        source: {
          snapshot: () => store.snapshot,
          retain: () => undefined,
          subscribe: (_id: string, listener: () => void) => store.subscribe(listener),
        },
      }),
    );
    const first = view.subscribe(() => undefined);
    const second = view.subscribe(() => undefined);
    first[Symbol.dispose]();
    expect(release).not.toHaveBeenCalled();

    const stopped = owner.stop();
    await expect(stopped).rejects.toMatchObject({ errors: [failure] });
    expect(owner.stop()).toBe(stopped);
    expect(owner.snapshot()).toMatchObject({ cleanups: 1, unresolved: [{ kind: 'cleanup' }] });
    await expect(async () => second[Symbol.dispose]()).rejects.toBe(failure);
    expect(release).toHaveBeenCalledOnce();
  },
);
