import { captureReadable, type Readable } from './readable.js';
import {
  batch,
  signalView,
  sameOutcome,
  assertEffectAllowed,
  SignalNode,
  type Signal,
} from './signals.js';
import { SourceReader, type Outcome } from './source-reader.js';
import { combineFailures } from './failures.js';

class ReadableBridge<T> {
  // A retained view must not keep the source alive after disposal.
  #binding:
    | {
        readonly get: () => T;
        readonly unsubscribe: () => void;
        // Undefined only invalidates the computed values that read a disposed bridge.
        readonly projection: SignalNode<Outcome<T> | undefined>;
      }
    | undefined;
  readonly #reader = new SourceReader();
  readonly view = signalView<T, Disposable>({
    get: () => {
      const outcome = this.#requireBinding().projection.view.get()!;
      if (outcome.outcome === 'error') throw outcome.error;
      return outcome.value;
    },
    subscribe: (listener: () => void) => this.#requireBinding().projection.view.subscribe(listener),
    [Symbol.dispose]: () => this.#dispose(),
  });

  constructor(source: Readable<T>) {
    const { get, subscribe } = captureReadable(source, 'bridge()');
    const unsubscribe = subscribe(() => this.#refresh());
    // Read once after attachment. Notifications during subscribe are covered by this read.
    const initial = this.#reader.read(get);
    if (initial.outcome === 'error') {
      try {
        unsubscribe();
      } catch (error) {
        throw new AggregateError([initial.error, error], 'Readable bridge construction failed');
      }
      throw initial.error;
    }
    const projection = new SignalNode<Outcome<T> | undefined>(initial);
    this.#binding = { get, unsubscribe, projection };
  }

  #requireBinding() {
    if (!this.#binding) throw new Error('Readable bridge has been disposed');
    return this.#binding;
  }

  #refresh() {
    this.#reader.dirty = true;
    const binding = this.#binding;
    // A read in progress repeats itself, including the first one.
    if (this.#reader.reading || !binding) return;
    assertEffectAllowed('refresh a bridge');
    // Revocation inside a getter must deliver terminal errors outside that getter.
    batch(() => {
      const next = this.#reader.read(binding.get, () => this.#binding === binding);
      if (!next) return;
      const before = binding.projection.view.get()!;
      binding.projection.set(sameOutcome(before, next) ? before : next);
    });
  }

  #dispose() {
    const binding = this.#binding;
    if (!binding) return;
    assertEffectAllowed('dispose a bridge');
    // Revoke before notifying so reentrant cleanup cannot release the source twice.
    this.#binding = undefined;
    const errors: unknown[] = [];
    for (const release of [() => binding.projection.publishNow(undefined), binding.unsubscribe]) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw combineFailures(errors, 'Readable bridge cleanup failed');
  }
}

// The caller owns the subscription, for example through lifetime.use() or a using declaration.
export function bridge<T>(source: Readable<T>): Signal<T> & Disposable {
  assertEffectAllowed('create a bridge');
  return new ReadableBridge(source).view;
}
