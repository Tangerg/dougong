import {
  DougongError,
  planConsumedCode,
  planForeignCode,
  planStaleCode,
} from "../errors/dougong-error.js";
import type { BindingReport, InstallationGraph, InstallationLayers } from "./installation-graph.js";
import {
  PendingInstallations,
  type GraphDeclaration,
  type InstallationRecord,
} from "./installation.js";
import type { Group, InstallationOrigin } from "./declarations.js";
import type { PluginContractDescriptor } from "./plugin.js";
import type { ChangeOperation } from "./change-set.js";

export type DirectImpactKind = "installed" | "updated" | "removed";
type ServiceProviderChange = { readonly contract: string } & (
  | { readonly provider: string; readonly previousProvider?: string }
  | { readonly provider?: never; readonly previousProvider: string }
);

export type InstallationImpact = { readonly installation: string } & (
  | { readonly kind: DirectImpactKind }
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
  readonly preparations: ReadonlyArray<{
    readonly id: string;
    readonly origin: InstallationOrigin | undefined;
  }>;
}
export declare abstract class Plan {
  protected readonly planIdentity: void;
  readonly report: PlanReport;
  readonly revisionSignal: AbortSignal;
}
export interface PreparedTransition {
  readonly intent: "change" | "start" | "stop";
  readonly groups: ReadonlyMap<string, Group>;
  readonly graph: InstallationGraph;
  readonly affected: ReadonlySet<InstallationRecord>;
  readonly previousLayers: InstallationLayers;
  readonly candidateLayers: InstallationLayers;
}

export interface CompiledChange {
  readonly report: PlanReport;
  readonly transition: PreparedTransition | null;
}

export function stalePlan(expectedRevision: number, stateRevision: number) {
  return new DougongError(planStaleCode, "Host state changed during or after planning", {
    details: { outcome: "rejected", expectedRevision, stateRevision },
  });
}

class PlanRevision {
  readonly pending = new PendingInstallations();
  readonly #controller = new AbortController();
  #entries: WeakMap<Plan, PreparedTransition | null> | DougongError = new WeakMap();

  get signal() {
    return this.#controller.signal;
  }

  get prepared() {
    if (this.#entries instanceof DougongError) throw this.#entries;
    return this.#entries;
  }

  retire(reason: DougongError) {
    this.#entries = Object.freeze(reason);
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
      revisionSignal: AbortSignal.any([revision.signal]),
    } satisfies Readonly<Plan>) as Plan;
    this.#issued.set(plan, "issued");
    prepared.set(plan, transition);
    return plan;
  }

  read(plan: Plan, revision: number): PreparedTransition | null {
    const issued = this.#issued.get(plan);
    if (issued === undefined)
      throw new DougongError(planForeignCode, "Plan was not issued by this Host");
    if (issued === "consumed")
      throw new DougongError(planConsumedCode, "Plan has already been consumed");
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

export function describeOperations(
  operations: ReadonlyArray<ChangeOperation>,
  previous: InstallationGraph,
  candidate: InstallationGraph,
): ReadonlyArray<PlanOperation> {
  return Object.freeze(
    operations.map((operation): PlanOperation => {
      switch (operation.kind) {
        case "install":
          return Object.freeze({
            kind: operation.kind,
            id: operation.installation.id,
            before: undefined,
            after: describeDeclaration(candidate.declarationFor(operation.installation)),
          });
        case "replace":
        case "configure":
          return Object.freeze({
            kind: operation.kind,
            id: operation.installation.id,
            before: describeDeclaration(previous.declarationFor(operation.installation)),
            after: describeDeclaration(candidate.declarationFor(operation.installation)),
          });
        case "remove":
          return Object.freeze({
            kind: operation.kind,
            id: operation.installation.id,
            before: describeDeclaration(previous.declarationFor(operation.installation)),
            after: undefined,
          });
        case "group":
        case "removeGroup":
          return Object.freeze({
            kind: operation.kind,
            id: operation.group.id,
            parentId: operation.group.parentId,
          });
      }
    }),
  );
}

export function describeImpact(
  previous: InstallationGraph,
  candidate: InstallationGraph,
  affected: ReadonlySet<InstallationRecord>,
  direct: ReadonlyMap<InstallationRecord, DirectImpactKind>,
): ReadonlyArray<InstallationImpact> {
  return Object.freeze(
    Array.from(affected, (record): InstallationImpact => {
      const installation = record.id;
      const kind = direct.get(record);
      if (kind) return Object.freeze({ installation, kind });

      // An indirect restart keeps its declaration but can cross several changed Service bindings.
      const services: ServiceProviderChange[] = [];
      for (const binding of candidate.dependenciesFor(record)) {
        if ("point" in binding) continue;
        const { contract, provider } = binding;
        const previousProvider = previous.providers.get(contract);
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

function describeDeclaration(declaration: GraphDeclaration): DeclarationSnapshot {
  return Object.freeze({ plugin: declaration.plugin.contracts, origin: declaration.origin });
}
