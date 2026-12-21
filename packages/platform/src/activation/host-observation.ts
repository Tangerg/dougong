import type { Host, HostStatus } from 'dougong';
import { captureSynchronousDisposer } from 'dougong/advanced';

interface ObservationBinding {
  readonly host: Pick<Host, 'stateRevision' | 'status'>;
  readonly changed: () => void;
  readonly unsubscribe: () => void;
  stateRevision: number;
  status: HostStatus;
}

// Registrations read committed Installations, the Host status and the destination Group. Core
// changes those only together with its state revision or status, so execution activity between
// commits, such as a borrow, leaves Platform diagnostics valid.
// Closing drops the callback first, so a notification already queued for the subscription is inert.
export class HostObservation {
  #binding: ObservationBinding | undefined;

  constructor(host: Host, changed: () => void) {
    // A failed subscription can leave a callback behind. It gains access only with a valid disposer.
    this.#binding = {
      host,
      changed,
      stateRevision: host.stateRevision,
      status: host.status,
      unsubscribe: captureSynchronousDisposer(
        host.diagnostics.subscribe(this.synchronize),
        'Host diagnostics subscription must return a Disposable',
      ),
    };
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
    const binding = this.#binding;
    this.#binding = undefined;
    binding?.unsubscribe();
  }
}
