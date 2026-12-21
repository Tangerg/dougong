import type { Host, SnapshotView } from 'dougong';
import { batchSnapshotNotifications, SnapshotPublisher } from 'dougong/advanced';
import type { ActivationPlan } from './plan.js';
import type { RegistrationRecord, RegistrationSnapshot, Selection } from './registration.js';
import { HostObservation } from './host-observation.js';

export type PlatformStatus = 'active' | 'disposing' | 'disposed';

export interface PlatformSnapshot {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: Readonly<Partial<Record<string, RegistrationSnapshot>>>;
}

type PlatformFacts = Pick<PlatformSnapshot, 'id' | 'apiVersion' | 'status'>;

export class PlatformDiagnostics<Reference> implements Disposable {
  readonly view: SnapshotView<PlatformSnapshot>;
  readonly #observation: HostObservation;
  readonly #publisher: SnapshotPublisher<PlatformSnapshot>;
  // Working rows follow registry order. Only the frozen name index is exposed to readers.
  readonly #rows: RegistrationSnapshot[] = [];
  #affected: Set<string> | undefined;

  constructor(
    platform: PlatformFacts,
    registrations: ReadonlyMap<string, RegistrationRecord<Reference>>,
    host: Host,
    checkPlacement: () => void,
  ) {
    this.#publisher = new SnapshotPublisher<PlatformSnapshot>(
      (previous) => this.#snapshot(platform, registrations, previous),
      host.reportError,
    );
    this.#observation = new HostObservation(host, () => {
      if (platform.status !== 'disposed') this.publishBefore(checkPlacement);
    });
    this.view = diagnosticView(this.#publisher.view, this.#observation);
  }

  publishBefore(withdraw: () => void, changes?: Iterable<Selection<Reference>>) {
    // Cancellation and withdrawal callbacks can synchronously read the new state.
    batchSnapshotNotifications(() => {
      this.#invalidate(changes);
      withdraw();
    });
  }

  publish(plan?: ActivationPlan<Reference>) {
    // An empty activation still validates the graph, but no Registration changes status.
    if (plan && !plan.selections.size && !plan.removals.size) return;
    this.#invalidate(plan?.affected());
  }

  #invalidate(changes?: Iterable<Selection<Reference>>) {
    // A pending Host change or removal must survive a subsequent, narrower invalidation.
    if (!changes) this.#affected = undefined;
    else if (this.#affected) {
      for (const { registration } of changes) this.#affected.add(registration.name);
    }
    this.#publisher.invalidate();
  }

  [Symbol.dispose]() {
    try {
      this.publishBefore(() => this.#observation.close());
    } finally {
      this.#publisher[Symbol.dispose]();
    }
  }

  #snapshot(
    platform: PlatformFacts,
    records: ReadonlyMap<string, RegistrationRecord<Reference>>,
    previous: PlatformSnapshot | undefined,
  ): PlatformSnapshot {
    let changed = previous?.status !== platform.status || this.#rows.length !== records.size;
    let index = 0;
    for (const registration of records.values()) {
      const prior = this.#rows[index];
      // New selections append. Removing a row invalidates all positions.
      const next =
        prior && this.#affected && !this.#affected.has(registration.name)
          ? prior
          : registration.snapshot!;
      changed ||= prior !== next;
      this.#rows[index++] = next;
    }
    this.#rows.length = index;
    (this.#affected ??= new Set()).clear();
    if (!changed && previous) return previous;
    const registrations: Record<string, RegistrationSnapshot> = Object.create(null);
    for (const snapshot of this.#rows) registrations[snapshot.name] = snapshot;
    return Object.freeze({
      id: platform.id,
      apiVersion: platform.apiVersion,
      status: platform.status,
      registrations: Object.freeze(registrations),
    });
  }
}

// A retained view must not capture its owner's constructor scope after the binding is detached.
function diagnosticView<T>(
  view: SnapshotView<T>,
  binding: Pick<HostObservation, 'synchronize'>,
): SnapshotView<T> {
  const get = () => {
    binding.synchronize();
    return view.get();
  };
  return Object.freeze({
    get,
    subscribe(listener: () => void) {
      if (typeof listener !== 'function') return view.subscribe(listener);
      let previous = get();
      return view.subscribe(() => {
        const current = get();
        if (current === previous) return;
        previous = current;
        return listener();
      });
    },
  });
}
