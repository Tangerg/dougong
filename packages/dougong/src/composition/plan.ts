import { createCancellation } from "../primitives/cancellation.js";
import type { CancellationSignal } from "../primitives/cancellation-signal.js";
import { DougongError } from "../errors/dougong-error.js";
import { freezeAbortReason } from "../primitives/abort-reason.js";
import type { BindingReport, InstallationSet, InstallationLayers } from "./installation-graph.js";
import { PendingInstallations, type InstallationRecord } from "./installation.js";
import type { Group, InstallationOrigin } from "./declarations.js";
import type { PluginContractDescriptor } from "./plugin.js";

type ServiceProviderChange = { readonly contract: string } & (
  | { readonly provider: string; readonly previousProvider?: string }
  | { readonly provider?: never; readonly previousProvider: string }
);

export type InstallationImpact = { readonly installation: string } & (
  | { readonly kind: "installed" | "updated" | "removed" }
  | { readonly kind: "providerChanged"; readonly services: ReadonlyArray<ServiceProviderChange> }
);
export interface DeclarationSnapshot {
  readonly plugin: PluginContractDescriptor;
  readonly origin: InstallationOrigin | undefined;
}
export type PlanOperation =
  | {
      readonly kind: "install";
      readonly id: string;
      readonly before: undefined;
      readonly after: DeclarationSnapshot;
    }
  | {
      readonly kind: "replace" | "configure";
      readonly id: string;
      readonly before: DeclarationSnapshot;
      readonly after: DeclarationSnapshot;
    }
  | {
      readonly kind: "remove";
      readonly id: string;
      readonly before: DeclarationSnapshot;
      readonly after: undefined;
    }
  | {
      readonly kind: "group" | "removeGroup";
      readonly id: string;
      readonly parentId: string | undefined;
    };
export interface PlanReport {
  readonly baseStateRevision: number;
  readonly operations: ReadonlyArray<PlanOperation>;
  readonly bindings: {
    readonly before: ReadonlyArray<BindingReport>;
    readonly after: ReadonlyArray<BindingReport>;
  };
  readonly impact: ReadonlyArray<InstallationImpact>;
  readonly stopOrder: ReadonlyArray<string>;
  readonly candidates: {
    readonly action: "declare" | "prepare";
    readonly installations: ReadonlyArray<{
      readonly id: string;
      readonly origin: InstallationOrigin | undefined;
    }>;
  };
}
export declare abstract class Plan {
  protected readonly planIdentity: void;
  readonly report: PlanReport;
  readonly revisionSignal: CancellationSignal;
}
export interface PreparedTransition extends InstallationSet {
  readonly intent: "change" | "start" | "stop";
  readonly groups: ReadonlyMap<string, Group>;
  readonly affected: ReadonlySet<InstallationRecord>;
  readonly previousLayers: InstallationLayers;
  readonly candidateLayers: InstallationLayers;
}

export interface CompiledChange {
  readonly report: PlanReport;
  readonly transition: PreparedTransition | null;
}

export function stalePlan(expectedRevision: number, stateRevision: number) {
  return new DougongError("PLAN_STALE", "Host state changed during or after planning", {
    details: { outcome: "rejected", expectedRevision, stateRevision },
  });
}

class PlanRevision {
  readonly pending = new PendingInstallations();
  readonly #controller = createCancellation();
  #entries: WeakMap<Plan, PreparedTransition | null> | DougongError = new WeakMap();

  get signal() {
    return this.#controller.signal;
  }

  get prepared() {
    if (this.#entries instanceof DougongError) throw this.#entries;
    return this.#entries;
  }

  retire(reason: DougongError) {
    this.#entries = freezeAbortReason(reason);
    this.pending.retire();
    return () => this.#controller.abort(reason);
  }
}

// Issuance survives revision retirement so stale and foreign Plans remain distinguishable.
export class PlanAuthority {
  readonly #issued = new WeakMap<Plan, "issued" | "consumed">();
  #current: PlanRevision | undefined;
  readonly #unpublished = new Set<() => void>();

  begin(installations: ReadonlyArray<InstallationRecord>) {
    const revision = (this.#current ??= new PlanRevision());
    for (const record of installations) record.projectFrom(revision.pending);
    return revision;
  }

  issue({ report, transition }: CompiledChange, revision: PlanRevision): Plan {
    const prepared = revision.prepared;
    const plan = Object.freeze({
      report,
      revisionSignal: revision.signal,
    } satisfies Readonly<Plan>) as Plan;
    this.#issued.set(plan, "issued");
    prepared.set(plan, transition);
    return plan;
  }

  read(plan: Plan, revision: number): PreparedTransition | null {
    const issued = this.#issued.get(plan);
    if (issued === undefined)
      throw new DougongError("PLAN_FOREIGN", "Plan was not issued by this Host");
    if (issued === "consumed")
      throw new DougongError("PLAN_CONSUMED", "Plan has already been consumed");
    const prepared = this.#current?.prepared.get(plan);
    if (prepared === undefined) {
      this.consume(plan);
      throw stalePlan(plan.report.baseStateRevision, revision);
    }
    return prepared;
  }

  consume(plan: Plan) {
    this.#issued.set(plan, "consumed");
    this.#current?.prepared.delete(plan);
  }

  // A shared rejection must remain authoritative after it reaches an individual caller.
  invalidate(reason: DougongError) {
    const revision = this.#current;
    if (!revision) return;
    this.#current = undefined;
    this.#unpublished.add(revision.retire(reason));
  }

  // Invalidation precedes publication. An abort listener may read diagnostics or start a new Plan.
  publish() {
    for (const notify of this.#unpublished) {
      this.#unpublished.delete(notify);
      notify();
    }
  }
}

export function describeImpact(
  previous: InstallationSet,
  candidate: InstallationSet,
  affected: ReadonlySet<InstallationRecord>,
): ReadonlyArray<InstallationImpact> {
  return Object.freeze(
    Array.from(affected, (record): InstallationImpact => {
      const installation = record.id;
      const before = previous.declarations.get(record);
      const after = candidate.declarations.get(record);
      if (!after) return Object.freeze({ installation, kind: "removed" });
      if (!before) return Object.freeze({ installation, kind: "installed" });
      if (before !== after) return Object.freeze({ installation, kind: "updated" });

      // An indirect restart keeps its declaration but can cross several changed Service bindings.
      const services: ServiceProviderChange[] = [];
      for (const binding of candidate.graph.dependenciesFor(record)) {
        if ("point" in binding) continue;
        const { contract, provider } = binding;
        const previousProvider = previous.graph.providers.get(contract);
        if (provider && affected.has(provider)) {
          services.push(
            Object.freeze({
              contract,
              provider: provider.id,
              ...(previousProvider && { previousProvider: previousProvider.id }),
            }),
          );
        } else if (previousProvider && affected.has(previousProvider)) {
          services.push(Object.freeze({ contract, previousProvider: previousProvider.id }));
        }
      }
      return Object.freeze({
        installation,
        kind: "providerChanged",
        services: Object.freeze(services),
      });
    }),
  );
}
