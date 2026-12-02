import type { StandardSchemaV1 } from "@standard-schema/spec";
import { assertTrimmedText } from "../primitives/text.js";

export const changeConflictCode = "CHANGE_CONFLICT";
export const changeConsumedCode = "CHANGE_CONSUMED";
export const changeForeignCode = "CHANGE_FOREIGN";
const configurationInvalidCode = "CONFIGURATION_INVALID";
export const contractConflictCode = "CONTRACT_CONFLICT";
export const contributionUnavailableCode = "CONTRIBUTION_UNAVAILABLE";
export const eventBeforeCommitCode = "EVENT_BEFORE_COMMIT";
export const groupConflictCode = "GROUP_CONFLICT";
export const groupCycleCode = "GROUP_CYCLE";
export const groupForeignCode = "GROUP_FOREIGN";
export const groupMissingCode = "GROUP_MISSING";
export const groupUncommittedCode = "GROUP_UNCOMMITTED";
export const hostBusyCode = "HOST_BUSY";
export const hostQuarantinedCode = "HOST_QUARANTINED";
export const installationConflictCode = "INSTALLATION_CONFLICT";
export const installationForeignCode = "INSTALLATION_FOREIGN";
export const installationUncommittedCode = "INSTALLATION_UNCOMMITTED";
export const lifetimeDisposedCode = "LIFETIME_DISPOSED";
export const planConsumedCode = "PLAN_CONSUMED";
export const planForeignCode = "PLAN_FOREIGN";
export const planStaleCode = "PLAN_STALE";
export const providesInvalidCode = "PROVIDES_INVALID";
export const serviceConflictCode = "SERVICE_CONFLICT";
export const serviceCycleCode = "SERVICE_CYCLE";
export const serviceMissingCode = "SERVICE_MISSING";
export const serviceUnavailableCode = "SERVICE_UNAVAILABLE";
export const shutdownTimeoutCode = "SHUTDOWN_TIMEOUT";
export const transitionFailedCode = "TRANSITION_FAILED";

export const configurationPhase = "configuration";

// One schema serves both strict construction and lenient diagnostic recording.
const detailKinds = Object.freeze({
  outcome: "outcome",
  phase: "text",
  installation: "text",
  contract: "text",
  dependencyPath: "path",
  affectedInstallations: "path",
  stateRevision: "revision",
  expectedRevision: "revision",
} as const);
const outcomes = Object.freeze(["rejected", "restored", "quarantined"] as const);

type DetailField = keyof typeof detailKinds;

interface DetailValues {
  readonly outcome: (typeof outcomes)[number];
  readonly text: string;
  readonly path: ReadonlyArray<string>;
  readonly revision: number;
}

export type ErrorDetails = {
  readonly [Field in DetailField]?: DetailValues[(typeof detailKinds)[Field]];
};

function readDetail(field: DetailField, raw: unknown) {
  switch (detailKinds[field]) {
    case "outcome":
      return outcomes.find((outcome) => outcome === raw);
    case "text":
      return typeof raw === "string" ? raw : undefined;
    case "revision":
      return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
    case "path":
      return Array.isArray(raw) && raw.every((item) => typeof item === "string")
        ? Object.freeze([...raw])
        : undefined;
  }
}

function isDetailField(key: string): key is DetailField {
  return Object.hasOwn(detailKinds, key);
}

// Construction rejects invalid declarations instead of silently dropping a caller's detail.
function captureDetails(source: object): ErrorDetails {
  const fields: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(source)) {
    if (!isDetailField(key)) throw new TypeError(`Unknown error detail '${key}'`);
    if (raw === undefined) continue;
    const field = readDetail(key, raw);
    if (field === undefined) throw new TypeError(`Invalid error detail '${key}'`);
    fields[key] = field;
  }
  return Object.freeze(fields);
}

// Diagnostics of a foreign error keep only the readable, valid details.
export function projectDetails(source: object): ErrorDetails {
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(detailKinds) as DetailField[]) {
    const field = readDetail(key, (source as Readonly<Record<string, unknown>>)[key]);
    if (field !== undefined) fields[key] = field;
  }
  return Object.freeze(fields);
}

export class DougongError<Code extends string = string> extends Error {
  override name = "DougongError";
  readonly code: Code;
  readonly details: ErrorDetails;

  constructor(
    code: Code,
    message: string,
    options?: ErrorOptions & { readonly details?: ErrorDetails },
  ) {
    assertTrimmedText(code, "DougongError code");
    if (typeof message !== "string") throw new TypeError("DougongError message must be a string");
    super(message, options);
    this.code = code;
    const details = options?.details;
    if (
      details !== undefined &&
      (!details || typeof details !== "object" || Array.isArray(details))
    )
      throw new TypeError("Error details must be an object");
    this.details = captureDetails(details ?? {});
  }
}

export function quarantinedHost(revision: number) {
  return new DougongError(hostQuarantinedCode, "Host execution is permanently quarantined", {
    details: { outcome: "quarantined", stateRevision: revision },
  });
}

export function isError(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (value === null || typeof value !== "object") return false;
  // An Error from another realm carries the native brand without this realm's prototype.
  if ("isError" in Error && typeof Error.isError === "function") return Error.isError(value);
  return (
    !(Symbol.toStringTag in value) && Object.prototype.toString.call(value) === "[object Error]"
  );
}

// Names alone cannot establish causality after cancellation overtakes an independent rejection.
export function isCancellationReason(signal: AbortSignal, error: unknown) {
  if (!signal.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    Object.is(error, reason) ||
    (isError(error) && error.name === "AbortError" && Object.is(error.cause, reason))
  );
}

// Restoration belongs to the original Host transaction, not an arbitrary cause chain.
// This classifies its receipt; it does not retire the Host or its external resources.
export function isRestoredCancellation(signal: AbortSignal, error: unknown): boolean {
  return (
    error instanceof DougongError &&
    error.code === transitionFailedCode &&
    error.details.outcome === "restored" &&
    isCancellationReason(signal, error.cause)
  );
}

export class ConfigurationValidationError extends DougongError {
  override name = "ConfigurationValidationError";
  readonly issues: ReadonlyArray<StandardSchemaV1.Issue>;

  constructor(
    issues: ReadonlyArray<StandardSchemaV1.Issue>,
    options?: ErrorOptions & { readonly details?: ErrorDetails },
  ) {
    const snapshot = snapshotValidationIssues(issues);
    super(
      configurationInvalidCode,
      `Invalid Plugin configuration:\n${snapshot.map((issue) => `  - ${issue.message}`).join("\n")}`,
      options,
    );
    this.issues = snapshot;
  }
}

// Copy validator issues so retained errors cannot retain third-party object graphs.
function snapshotValidationIssues(
  issues: ReadonlyArray<StandardSchemaV1.Issue>,
): ReadonlyArray<StandardSchemaV1.Issue> {
  return Object.freeze(
    issues.map(({ message, path }) =>
      Object.freeze({
        message,
        ...(path === undefined
          ? {}
          : {
              path: Object.freeze(
                path.map((segment) =>
                  typeof segment === "object" ? Object.freeze({ key: segment.key }) : segment,
                ),
              ),
            }),
      }),
    ),
  );
}
