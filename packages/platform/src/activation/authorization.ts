import type { AdmissionRequest, Authorizer } from "../admission/permissions.js";
import { describeArtifact, type ArtifactDescriptor } from "../artifacts/artifact.js";
import { Preparation } from "./preparation.js";

export function authorizeArtifact(
  authorize: Authorizer["authorize"],
  artifact: ArtifactDescriptor,
  operation: AdmissionRequest["operation"],
  signal: AbortSignal,
) {
  return Preparation.waitFor(
    (admissionSignal) =>
      requireApproval(
        authorize(
          Object.freeze({ artifact: describeArtifact(artifact), operation }),
          admissionSignal,
        ),
      ),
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
