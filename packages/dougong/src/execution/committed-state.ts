import type { FailureGroup } from "../errors/recorded-failure.js";
import type { InstallationRecord } from "../composition/installation.js";
import type { CompositionState } from "../composition/planner.js";
import type { InstallationGraph, InstallationSet } from "../composition/installation-graph.js";
import type { HostSnapshot } from "../inspection/diagnostics.js";
import type { Instance } from "./instance.js";

export type QuarantinedGraph = Pick<InstallationGraph, "byId" | "bindings"> &
  Pick<HostSnapshot, "installations">;

// Only a healthy Host owns declarations it can execute again.
type Execution =
  | (InstallationSet & {
      readonly phase: "running";
      readonly instances: ReadonlyMap<InstallationRecord, Instance>;
    })
  | (InstallationSet & { readonly phase: "stopped"; readonly instances?: never })
  | {
      readonly phase: "quarantined";
      readonly graph: QuarantinedGraph;
      readonly failures: FailureGroup;
    };

export type NextCommittedState = Pick<CompositionState, "groups"> & Execution;
export type CommittedState = Pick<CompositionState, "revision"> & NextCommittedState;
export type HealthyState = Exclude<CommittedState, { readonly phase: "quarantined" }>;
export type RunningState = Extract<CommittedState, { readonly phase: "running" }>;
