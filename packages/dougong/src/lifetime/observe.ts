import { assertSynchronous, type SynchronousResult } from '../primitives/async-result.js';
import { captureReadable, type Readable } from '../primitives/readable.js';
import { SourceReader } from '../primitives/source-reader.js';
import { Lifetime, type ChildLifetime, type LifetimeContext } from './lifetime.js';
import { markControlHandle } from './obligations.js';

export type Observer<T, Result = void> = (
  value: T,
  lifetime: ChildLifetime,
) => SynchronousResult<Result>;

// Each value of the source owns one child Lifetime, which ends before the next one begins.
export function observe<T, Result = void>(
  lifetime: LifetimeContext,
  source: Readable<T>,
  observer: Observer<T, Result>,
): AsyncDisposable {
  const owner = Lifetime.of(lifetime);
  const { get, subscribe } = captureReadable(source, 'observe()');
  if (typeof observer !== 'function') throw new TypeError('Observer must be a function');
  const handle = owner.child('observation');
  const scope = Lifetime.of(handle);
  const reader = new SourceReader();
  let current!: { readonly value: T; readonly lifetime: Lifetime };
  let replacing = false;

  function read() {
    const latest = reader.read(get, () => scope.acceptsWork);
    if (latest?.outcome === 'error') throw latest.error;
    return latest;
  }

  function open() {
    const child = scope.child('observed value');
    // Creating the child can synchronously change the source.
    const latest = read();
    if (!latest) return;
    current = { value: latest.value, lifetime: Lifetime.of(child) };
    assertSynchronous(
      observer(latest.value, child),
      'Observers must be synchronous; use lifetime.spawn() for async work',
    );
  }

  async function replace() {
    try {
      while (reader.dirty && scope.acceptsWork) {
        const latest = read();
        if (!latest || Object.is(latest.value, current.value)) continue;
        // A failed release quarantines the Host, which closes this scope as well.
        await current.lifetime.retire();
        if (scope.acceptsWork) open();
      }
    } catch (error) {
      void scope.retire();
      throw error;
    }
    replacing = false;
  }

  function follow() {
    reader.dirty = true;
    // A sealed owner keeps its current value, because consumers can still need the resources.
    if (replacing || !scope.acceptsWork) return;
    replacing = true;
    scope.spawn(replace);
  }

  try {
    scope.registerSynchronousCleanup(() => subscribe(follow));
    open();
  } catch (error) {
    void scope.retire();
    throw error;
  }
  // A retained handle must not reach the source or the observer.
  return markControlHandle(Object.freeze({ [Symbol.asyncDispose]: handle[Symbol.asyncDispose] }));
}
