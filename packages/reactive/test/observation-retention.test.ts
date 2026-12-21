import { createCancellation } from 'dougong';
import { expect, it, vi } from 'vitest';
import { expectCollected } from '../../../shared/test-support/garbage';
import { ControlledReadable } from '../../../shared/test-support/controlled-readable';
import { observe, type ObservationOwner, type Readable } from '../src';

it.each(['missing release', 'release getter failure', 'registration failure'] as const)(
  'detaches a rejected observation when its owner reports %s',
  async (failure) => {
    let registeredCleanup!: () => unknown;
    const subscribe = vi.fn<Readable<number>['subscribe']>();
    const child = vi.fn<ObservationOwner['child']>();
    const spawn = vi.fn<ObservationOwner['spawn']>();

    function rejectObservation() {
      const source: Readable<number> = { get: () => 1, subscribe };
      const observer = () => {};
      const owner: ObservationOwner = {
        defer(cleanup) {
          registeredCleanup = cleanup;
          if (failure === 'registration failure') throw new Error(failure);
          if (failure === 'missing release') return {} as never;
          return {
            get [Symbol.asyncDispose](): () => Promise<void> {
              throw new Error(failure);
            },
          };
        },
        child,
        spawn,
      };
      expect(() => observe(owner, source, observer)).toThrow(
        failure === 'missing release'
          ? 'ObservationOwner.defer() must return an AsyncDisposable'
          : failure,
      );
      return {
        source: new WeakRef(source),
        observer: new WeakRef(observer),
        owner: new WeakRef(owner),
      };
    }

    const references = rejectObservation();
    expect(subscribe).not.toHaveBeenCalled();
    expect(child).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await expectCollected(references);
    await registeredCleanup();
  },
);

const releaseOutcomes = ['success', 'unsubscribe failure', 'child failure'] as const;

it.each(releaseOutcomes)('detaches the closed observation after %s', async (outcome) => {
  let registeredCleanup!: () => unknown;
  const observed: number[] = [];
  let releasedChildren = 0;
  const failure = outcome === 'success' ? undefined : new Error(outcome);
  let childReference!: WeakRef<AsyncDisposable>;
  const release = async (cleanup: () => unknown) => {
    try {
      await cleanup();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  async function closeObservation() {
    const source = new ControlledReadable(1);
    const readable: Readable<number> = {
      get: () => source.get(),
      subscribe(listener) {
        const subscription = source.subscribe(listener);
        return {
          [Symbol.dispose]() {
            subscription[Symbol.dispose]();
            if (outcome === 'unsubscribe failure') throw failure;
          },
        };
      },
    };
    const observer = (value: number) => observed.push(value);
    const context = { source, observer };
    const owner: ObservationOwner & { readonly context: typeof context } = {
      context,
      defer(cleanup) {
        registeredCleanup = cleanup;
        return {
          async [Symbol.asyncDispose]() {
            await cleanup();
          },
        };
      },
      child() {
        const child = {
          async [Symbol.asyncDispose]() {
            releasedChildren++;
            if (outcome === 'child failure') throw failure;
          },
        };
        childReference = new WeakRef(child);
        return child;
      },
      spawn(task) {
        const controller = createCancellation();
        const result = Promise.resolve().then(() => task(controller.signal));
        return {
          result,
          async [Symbol.asyncDispose]() {
            controller.abort();
            await result;
          },
        };
      },
    };
    const handle = observe(owner, readable, observer);
    expect(await release(() => handle[Symbol.asyncDispose]())).toBe(failure);
    expect(source.subscriptionsDisposed).toBe(1);
    return {
      handle,
      references: {
        child: childReference,
        source: new WeakRef(source),
        observer: new WeakRef(observer),
        owner: new WeakRef(owner),
      },
    };
  }

  const { handle, references } = await closeObservation();
  expect(observed).toEqual([1]);
  expect(releasedChildren).toBe(1);
  await expectCollected(references);
  expect(await release(registeredCleanup)).toBe(failure);
  expect(await release(() => handle[Symbol.asyncDispose]())).toBe(failure);
  expect(releasedChildren).toBe(1);
});
