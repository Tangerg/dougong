import type { ErrorSnapshot } from "../errors/recorded-failure.js";
import type { DeclarationSnapshot } from "../composition/plan.js";
import type { LifetimeSnapshot } from "../lifetime/lifetime-diagnostics.js";
import type { BindingReport } from "../composition/installation-graph.js";

export type HostStatus =
  "stopped" | "starting" | "running" | "changing" | "stopping" | "quarantined";

export type InstallationSnapshot = DeclarationSnapshot & {
  readonly id: string;
  readonly groupId: string | undefined;
} & (
    | {
        readonly status: "running" | "changing";
        readonly generation: number;
        readonly lifetime: LifetimeSnapshot;
      }
    | {
        readonly status: "stopped" | "changing" | "quarantined";
        readonly generation: undefined;
        readonly lifetime: undefined;
      }
  );

export interface GroupSnapshot {
  readonly id: string;
  readonly parentId: string | undefined;
}

export interface HostSnapshot {
  readonly name: string;
  readonly status: HostStatus;
  readonly stateRevision: number;
  readonly installations: ReadonlyArray<InstallationSnapshot>;
  readonly groups: ReadonlyArray<GroupSnapshot>;
  readonly bindings: ReadonlyArray<BindingReport>;
  readonly unresolved: ReadonlyArray<{
    readonly installation: string;
    readonly generation: number;
    readonly lifetime: LifetimeSnapshot;
  }>;
  readonly error: ErrorSnapshot | undefined;
}
