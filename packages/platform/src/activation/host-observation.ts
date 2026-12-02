import { disposeSymbol, type Disposable, type HostSnapshot, type SnapshotView } from "dougong";

// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #synchronize: (() => void) | undefined;
  readonly #subscription: Disposable;

  constructor(source: SnapshotView<HostSnapshot>, synchronize: () => void) {
    this.#synchronize = synchronize;
    this.#subscription = source.subscribe(this.synchronize);
    Object.freeze(this);
  }

  readonly synchronize = () => this.#synchronize?.();

  close() {
    this.#synchronize = undefined;
    this.#subscription[disposeSymbol]();
  }
}
