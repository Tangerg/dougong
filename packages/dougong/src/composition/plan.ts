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
import type { ChangeOperation } from "./change-set.js";

export type DirectImpactKind = "installed" | "updated" | "removed";
type ProviderChange =
  | { readonly provider: string; readonly previousProvider?: string }
  | { readonly provider?: never; readonly previousProvider: string };
export type ImpactReason =
  | {
      readonly installation: string;
      readonly kind: DirectImpactKind;
      readonly contract?: never;
      readonly provider?: never;
      readonly previousProvider?: never;
    }
  | ({
      readonly installation: string;
      readonly kind: "providerChanged";
      readonly contract: string;
    } & ProviderChange);
export interface DeclarationSnapshot {
  readonly pluginName: string;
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
  readonly affectedInstallations: ReadonlyArray<string>;
  readonly reasons: ReadonlyArray<ImpactReason>;
  readonly stopOrder: ReadonlyArray<string>;
  readonly prepareOrder: ReadonlyArray<string>;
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

// Issued Plans outlive invalidation so a stale Plan stays distinguishable from a foreign one.
// Replacing the prepared map at each revision drops every superseded graph without retaining Plans.
export class PlanAuthority {
  readonly #issued = new WeakMap<Plan, "issued" | "consumed">();
  #prepared = new WeakMap<Plan, PreparedTransition | null>();
  #pending = new PendingInstallations();
  #revision: AbortController | undefined;
  readonly #unpublished = new Map<AbortController, DougongError>();

  get revision() {
    return (this.#revision ??= new AbortController());
  }

  issue(
    { report, transition }: CompiledChange,
    newInstallations: ReadonlyArray<InstallationRecord>,
    revision: AbortController,
  ): Plan {
    const superseded = this.#unpublished.get(revision);
    if (superseded) throw superseded;
    const plan = Object.freeze({
      report,
      revisionSignal: AbortSignal.any([revision.signal]),
    } satisfies Readonly<Plan>) as Plan;
    for (const record of newInstallations) this.#pending.attach(record);
    this.#issued.set(plan, "issued");
    this.#prepared.set(plan, transition);
    return plan;
  }

  read(plan: Plan, revision: number): PreparedTransition | null {
    const issued = this.#issued.get(plan);
    if (issued === undefined)
      throw new DougongError(planForeignCode, "Plan was not issued by this Host");
    if (issued === "consumed")
      throw new DougongError(planConsumedCode, "Plan has already been consumed");
    const prepared = this.#prepared.get(plan);
    if (prepared === undefined) {
      this.consume(plan);
      throw stalePlan(plan.report.baseStateRevision, revision);
    }
    return prepared;
  }

  consume(plan: Plan) {
    this.#issued.set(plan, "consumed");
    this.#prepared.delete(plan);
  }

  // A shared rejection must remain authoritative after it reaches an individual caller.
  invalidate(reason: DougongError) {
    const previous = this.#revision;
    this.#revision = undefined;
    this.#pending.retire();
    this.#pending = new PendingInstallations();
    this.#prepared = new WeakMap();
    if (previous) this.#unpublished.set(previous, Object.freeze(reason));
  }

  // Invalidation precedes publication. An abort listener may read diagnostics or start a new Plan.
  publish() {
    for (const [revision, reason] of this.#unpublished) {
      this.#unpublished.delete(revision);
      revision.abort(reason);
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
): ReadonlyArray<ImpactReason> {
  const reasons: ImpactReason[] = [];
  for (const installation of affected) {
    const kind = direct.get(installation);
    if (kind) {
      reasons.push(Object.freeze({ installation: installation.id, kind }));
      continue;
    }
    // Indirectly affected declarations are unchanged; only their actual providers may have moved.
    for (const binding of candidate.dependenciesFor(installation)) {
      if ("point" in binding) continue;
      const { contract, provider } = binding;
      const providers = providerChange(previous.providers.get(contract), provider, affected);
      if (!providers) continue;
      reasons.push(
        Object.freeze({
          installation: installation.id,
          kind: "providerChanged",
          contract,
          ...providers,
        }),
      );
    }
  }
  return Object.freeze(reasons);
}

function providerChange(
  previousProvider: InstallationRecord | undefined,
  provider: InstallationRecord | undefined,
  affected: ReadonlySet<InstallationRecord>,
): ProviderChange | undefined {
  if (provider && affected.has(provider))
    return {
      provider: provider.id,
      ...(previousProvider && { previousProvider: previousProvider.id }),
    };
  if (previousProvider && affected.has(previousProvider))
    return { previousProvider: previousProvider.id };
  return undefined;
}

function describeDeclaration(declaration: GraphDeclaration): DeclarationSnapshot {
  return Object.freeze({ pluginName: declaration.plugin.name, origin: declaration.origin });
}
