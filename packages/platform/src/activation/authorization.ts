import type { AdmissionRequest, Authorizer } from "../admission/permissions.js";
import type { ArtifactOrigin } from "../artifacts/artifact.js";
import { callAdapter } from "./call-adapter.js";

export function authorizeArtifact(
  authorize: Authorizer["authorize"],
  origin: ArtifactOrigin,
  operation: AdmissionRequest["operation"],
  signal: AbortSignal,
) {
  return callAdapter(
    (admissionSignal) =>
      requireApproval(authorize(Object.freeze({ origin, operation }), admissionSignal)),
    signal,
  );
}

// A pending decision must not retain the request through a waiting async frame.
async function requireApproval(decision: unknown) {
  if ((await decision) !== undefined)
    throw new TypeError(
      "Authorizer must return no value on approval and throw or reject on denial",
    );
}
