import type { HostSnapshot, InstallationSnapshot, SnapshotView } from "dougong";
import { ReadonlyMapSnapshot } from "dougong/advanced";
import type { RegistrationRecord, RegistrationSnapshot } from "../catalog/registration.js";
import type { HostObservation } from "./host-observation.js";

export type PlatformStatus = "active" | "disposing" | "disposed";

export interface PlatformSnapshot {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: ReadonlyMap<string, RegistrationSnapshot>;
}

export interface PlatformFacts<Reference> {
  readonly id: string;
  readonly apiVersion: string;
  readonly status: PlatformStatus;
  readonly registrations: ReadonlyMap<string, RegistrationRecord<Reference>>;
  readonly hostSnapshot: HostSnapshot | undefined;
}

// Platforms sharing an immutable Core snapshot can use the same installation index.
const installationsBySnapshot = new WeakMap<
  HostSnapshot,
  ReadonlyMap<string, InstallationSnapshot>
>();

function installationById(snapshot: HostSnapshot, id: string) {
  let index = installationsBySnapshot.get(snapshot);
  if (!index) {
    index = new Map(snapshot.installations.map((installation) => [installation.id, installation]));
    installationsBySnapshot.set(snapshot, index);
  }
  return index.get(id);
}

// Unchanged registrations keep their snapshot identity so subscribers can compare by reference.
export function projectPlatformSnapshot<Reference>(
  facts: PlatformFacts<Reference>,
  previous?: PlatformSnapshot,
): PlatformSnapshot {
  let changed =
    previous?.status !== facts.status || previous.registrations.size !== facts.registrations.size;
  const entries = [...facts.registrations].map(([name, registration]) => {
    const before = previous?.registrations.get(name);
    const installation =
      facts.hostSnapshot && registration.installation
        ? installationById(facts.hostSnapshot, registration.id)
        : undefined;
    const next = registration.snapshot(installation, before);
    if (before !== next) changed = true;
    return [name, next] as const;
  });
  if (!changed && previous) return previous;
  return Object.freeze({
    id: facts.id,
    apiVersion: facts.apiVersion,
    status: facts.status,
    registrations: new ReadonlyMapSnapshot(entries),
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
