import type { SnapshotView } from "dougong";
import type { RegistrationRecord, RegistrationSnapshot } from "./registration.js";
import type { HostObservation } from "./host-observation.js";

export type PlatformStatus = "active" | "disposing" | "disposed";

export interface PlatformSnapshot {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: Readonly<Partial<Record<string, RegistrationSnapshot>>>;
}

export interface PlatformFacts<Reference> {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: ReadonlyMap<string, RegistrationRecord<Reference>>;
}

// Unchanged registrations keep their snapshot identity so subscribers can compare by reference.
export function projectPlatformSnapshot<Reference>(
  facts: PlatformFacts<Reference>,
  previous: PlatformSnapshot | undefined,
  affected: ReadonlySet<string> | undefined,
): PlatformSnapshot {
  let changed = previous?.status !== facts.status;
  const registrations: Record<string, RegistrationSnapshot> = Object.create(null);
  for (const registration of facts.registrations.values()) {
    // The registry holds selected records only. Removal deletes the entry before publication.
    const { name } = registration;
    const prior = previous?.registrations[name];
    const next = prior && affected && !affected.has(name) ? prior : registration.snapshot!;
    changed ||= prior !== next;
    registrations[name] = next;
  }
  if (
    !changed &&
    previous &&
    Object.keys(previous.registrations).length === facts.registrations.size
  )
    return previous;
  return Object.freeze({
    id: facts.id,
    apiVersion: facts.apiVersion,
    status: facts.status,
    registrations: Object.freeze(registrations),
  });
}

// A retained view must not capture its owner's constructor scope after the binding is detached.
export function diagnosticView<T>(
  view: SnapshotView<T>,
  binding: Pick<HostObservation, "synchronize">,
): SnapshotView<T> {
  const get = () => {
    binding.synchronize();
    return view.get();
  };
  return Object.freeze({
    get,
    subscribe(listener: () => void) {
      if (typeof listener !== "function") return view.subscribe(listener);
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
