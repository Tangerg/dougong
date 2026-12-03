import { disposeSymbol, type HostSnapshot, type SnapshotView } from "dougong";
import { assertSynchronous } from "dougong/advanced";

// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #synchronize: (() => void) | undefined;
  #subscription: Disposable | undefined;

  constructor(source: SnapshotView<HostSnapshot>, synchronize: () => void) {
    this.#synchronize = synchronize;
    this.#subscription = source.subscribe(this.synchronize);
    Object.freeze(this);
  }

  readonly synchronize = () => this.#synchronize?.();

  close() {
    this.#synchronize = undefined;
    const subscription = this.#subscription;
    this.#subscription = undefined;
    assertSynchronous(
      subscription?.[disposeSymbol](),
      "Host diagnostics withdrawal must be synchronous",
    );
  }
}
