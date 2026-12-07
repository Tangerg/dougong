import { disposeSymbol, type Host } from "dougong";

interface ObservationBinding {
  readonly diagnostics: Host["diagnostics"];
  readonly changed: () => void;
  revision: number;
}

// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #binding: ObservationBinding | undefined;
  readonly #subscription: Disposable;

  constructor(diagnostics: Host["diagnostics"], changed: () => void) {
    this.#binding = { diagnostics, changed, revision: diagnostics.version() };
    this.#subscription = diagnostics.subscribe(this.synchronize);
    Object.freeze(this);
  }

  readonly synchronize = () => {
    const binding = this.#binding;
    if (!binding) return;
    const revision = binding.diagnostics.version();
    if (revision <= binding.revision) return;
    binding.revision = revision;
    binding.changed();
  };

  close() {
    this.#binding = undefined;
    this.#subscription[disposeSymbol]();
  }
}
