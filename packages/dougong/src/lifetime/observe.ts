import type { Readable } from '@dougongjs/reactive';
import type { ChildLifetime, LifetimeContext } from './lifetime.js';

// Gives each value of the source its own Lifetime. The previous one has ended before the next one
// begins, so two values never hold the same resource. Values that arrive meanwhile are skipped. A
// source or observer that fails ends the observation.
export function observe<T>(
  lifetime: LifetimeContext,
  source: Readable<T>,
  observer: (value: T, lifetime: ChildLifetime) => void,
): () => Promise<void> {
  const scope = lifetime.child('observation');
  let current: { readonly value: T; readonly lifetime: ChildLifetime };
  let replacing = false;

  function open() {
    current = { value: source.get(), lifetime: scope.child('observed value') };
    observer(current.value, current.lifetime);
  }

  async function replace() {
    try {
      while (!Object.is(source.get(), current.value)) {
        await current.lifetime.dispose();
        if (scope.signal.aborted) return;
        open();
      }
      replacing = false;
    } catch (error) {
      end();
      throw error;
    }
  }

  // What cannot be released stays with the owner, which fails with the same error when it is disposed.
  function end() {
    scope.dispose().catch(() => {});
  }

  try {
    // Subscribing before the first read leaves no gap in which a change could be missed.
    scope.defer(
      source.subscribe(() => {
        if (replacing || scope.signal.aborted) return;
        replacing = true;
        scope.spawn(replace);
      }),
    );
    open();
  } catch (error) {
    end();
    throw error;
  }
  return scope.dispose;
}
