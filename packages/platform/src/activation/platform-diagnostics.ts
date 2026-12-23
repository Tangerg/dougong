import type { Host, HostStatus, SnapshotView } from 'dougong';
import { batchSnapshotNotifications, SnapshotPublisher } from 'dougong/advanced';
import type { RegistrationRecord, RegistrationSnapshot } from './registration.js';

export type PlatformStatus = 'active' | 'disposing' | 'disposed';

export interface PlatformSnapshot {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: ReadonlyArray<RegistrationSnapshot>;
}

type PlatformFacts = Pick<PlatformSnapshot, 'id' | 'apiVersion' | 'status'>;

// Core changes everything a Registration reads together with the Host revision or status.
interface HostBinding {
  readonly host: Pick<Host, 'stateRevision' | 'status'>;
  readonly changed: () => void;
  readonly subscription: Disposable;
  stateRevision: number;
  status: HostStatus;
}

export class PlatformDiagnostics<Reference> implements Disposable {
  readonly #publisher: SnapshotPublisher<PlatformSnapshot>;
  // Cleared on disposal, so a retained view cannot keep the Host alive.
  #host: HostBinding | undefined;

  constructor(
    platform: PlatformFacts,
    registrations: ReadonlyMap<string, RegistrationRecord<Reference>>,
    host: Host,
    hostChanged: () => void,
  ) {
    this.#publisher = new SnapshotPublisher<PlatformSnapshot>(
      (previous) => projectPlatform(platform, registrations, previous),
      host.reportError,
    );
    this.#host = {
      host,
      changed: hostChanged,
      stateRevision: host.stateRevision,
      status: host.status,
      subscription: host.diagnostics.subscribe(() => this.#synchronize()),
    };
  }

  readonly view: SnapshotView<PlatformSnapshot> = Object.freeze({
    get: () => this.#get(),
    subscribe: (listener: () => void) => this.#subscribe(listener),
  });

  // Callbacks of the accompanying withdrawal can synchronously read the new state.
  publish(withdraw?: () => void) {
    batchSnapshotNotifications(() => {
      this.#publisher.invalidate();
      withdraw?.();
    });
  }

  [Symbol.dispose]() {
    this.#host?.subscription[Symbol.dispose]();
    this.#host = undefined;
    this.publish();
    this.#publisher[Symbol.dispose]();
  }

  // An earlier Host listener can read this view before its own subscription has run.
  #synchronize() {
    const binding = this.#host;
    if (!binding) return;
    const { stateRevision, status } = binding.host;
    if (stateRevision === binding.stateRevision && status === binding.status) return;
    binding.stateRevision = stateRevision;
    binding.status = status;
    this.publish(binding.changed);
  }

  #get() {
    this.#synchronize();
    return this.#publisher.view.get();
  }

  // Most Host commits concern other owners and leave every Registration unchanged.
  #subscribe(listener: () => void) {
    if (typeof listener !== 'function') return this.#publisher.view.subscribe(listener);
    let previous = this.#get();
    return this.#publisher.view.subscribe(() => {
      const current = this.#get();
      if (current === previous) return;
      previous = current;
      return listener();
    });
  }
}

function projectPlatform<Reference>(
  { id, apiVersion, status }: PlatformFacts,
  records: ReadonlyMap<string, RegistrationRecord<Reference>>,
  previous: PlatformSnapshot | undefined,
): PlatformSnapshot {
  const registrations = Array.from(records.values(), (record) => record.snapshot!);
  if (
    previous?.status === status
    && previous.registrations.length === registrations.length
    && registrations.every((row, index) => row === previous.registrations[index])
  )
    return previous;
  return Object.freeze({
    id,
    apiVersion,
    status,
    registrations: Object.freeze(registrations),
  });
}
