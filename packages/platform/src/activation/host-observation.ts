import { disposeSymbol, type Host, type HostStatus } from "dougong";

interface ObservationBinding {
  readonly host: Pick<Host, "stateRevision" | "status">;
  readonly changed: () => void;
  stateRevision: number;
  status: HostStatus;
}

// Registrations read committed Installations, the Host status and the destination Group. Core
// changes those only together with its state revision or status, so execution activity between
// commits, such as a borrow, leaves Platform diagnostics valid.
// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #binding: ObservationBinding | undefined;
  readonly #subscription: Disposable;

  constructor(host: Host, changed: () => void) {
    this.#binding = { host, changed, stateRevision: host.stateRevision, status: host.status };
    this.#subscription = host.diagnostics.subscribe(this.synchronize);
    Object.freeze(this);
  }

  readonly synchronize = () => {
    const binding = this.#binding;
    if (!binding) return;
    const { stateRevision, status } = binding.host;
    if (stateRevision === binding.stateRevision && status === binding.status) return;
    binding.stateRevision = stateRevision;
    binding.status = status;
    binding.changed();
  };

  close() {
    this.#binding = undefined;
    this.#subscription[disposeSymbol]();
  }
}
