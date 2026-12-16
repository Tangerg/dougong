import type { CancellationSignal } from "dougong";
import { waitForResult } from "dougong/advanced";
import type { AdmissionRequest, Authorizer } from "../admission/permissions.js";
import type { ArtifactOrigin } from "../artifacts/artifact.js";

export function authorizeArtifact(
  authorize: Authorizer,
  origin: ArtifactOrigin,
  operation: AdmissionRequest["operation"],
  signal: CancellationSignal,
) {
  return waitForResult(signal, (admissionSignal) =>
    requireApproval(authorize(Object.freeze({ origin, operation }), admissionSignal)),
  );
}

// A pending decision must not retain the request through a waiting async frame.
async function requireApproval(decision: unknown) {
  if ((await decision) !== undefined)
    throw new TypeError(
      "Authorizer must return no value on approval and throw or reject on denial",
    );
}
