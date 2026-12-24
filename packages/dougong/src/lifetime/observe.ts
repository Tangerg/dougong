import type { Readable } from '@dougongjs/reactive';
import { isCancellationReason } from './cancellation.js';
import type { ChildLifetime, LifetimeContext } from './lifetime.js';

/**
 * Gives every value of the source a Lifetime of its own, which has ended before that of the next
 * value begins. Values that are replaced meanwhile are skipped. The returned function ends the
 * observation, and so does an error in the source or the observer. An error for the first value is
 * thrown to the caller. A later one goes to `onError` of the Host.
 */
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
      while (!scope.signal.aborted && !Object.is(source.get(), current.value)) {
        await current.lifetime.dispose();
        if (!scope.signal.aborted) open();
      }
      replacing = false;
    } catch (error) {
      if (isCancellationReason(scope.signal, error)) return;
      end();
      throw error;
    }
  }

  function end() {
    scope.dispose().catch(reportedByOwner);
  }

  try {
    scope.defer(
      source.subscribe(() => {
        if (replacing || lifetime.signal.aborted) return;
        replacing = true;
        lifetime.spawn(replace);
      }),
    );
    open();
  } catch (error) {
    end();
    throw error;
  }
  return scope.dispose;
}

function reportedByOwner() {}
