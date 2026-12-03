import { RecordedFailure, type Awaitable } from "dougong";
import { captureDataArray, isTrimmedText } from "dougong/advanced";
import type { ArtifactDescriptor } from "../artifacts/artifact.js";
import { PlatformError, admissionPhase } from "../errors/platform-error.js";
import { permissionDeniedCode } from "../errors/error-codes.js";

export interface AdmissionRequest {
  readonly artifact: ArtifactDescriptor;
  readonly operation: "load" | "activate";
}

// Admission authorizes an attempt; it cannot constrain code already executing in the same realm.
export interface Authorizer {
  readonly authorize: (request: AdmissionRequest, signal: AbortSignal) => Awaitable<void>;
}

export class PermissionDeniedError extends PlatformError {
  override readonly name: string = "PermissionDeniedError";
  readonly [RecordedFailure.fields]: {
    readonly manifestName: string;
    readonly denied: ReadonlyArray<string>;
  };

  get fields() {
    return this[RecordedFailure.fields];
  }

  constructor(manifestName: string, denied: ReadonlyArray<string>) {
    if (!isTrimmedText(manifestName)) {
      throw new TypeError("PermissionDeniedError manifestName must be a non-empty trimmed string");
    }
    const immutableDenied = captureDataArray(denied, "PermissionDeniedError denied permissions");
    for (const [index, permission] of immutableDenied.entries()) {
      if (!isTrimmedText(permission)) {
        throw new TypeError(
          `PermissionDeniedError denied permission at index ${index} must be a non-empty trimmed string`,
        );
      }
    }
    super(
      permissionDeniedCode,
      `Manifest '${manifestName}' was denied permissions: ${immutableDenied.join(", ")}`,
      { details: { outcome: "rejected", phase: admissionPhase } },
    );
    this[RecordedFailure.fields] = Object.freeze({ manifestName, denied: immutableDenied });
  }
}

export class PermissionSet implements Authorizer {
  readonly #allowed: ReadonlySet<string>;

  constructor(allowed: Iterable<string> & object = []) {
    if (!allowed || (typeof allowed !== "object" && typeof allowed !== "function")) {
      throw new TypeError("PermissionSet permissions must be an iterable object");
    }
    const permissions = new Set<string>();
    for (const permission of allowed) {
      if (!isTrimmedText(permission))
        throw new TypeError("PermissionSet entry must be a non-empty trimmed string");
      permissions.add(permission);
    }
    this.#allowed = permissions;
    Object.freeze(this);
  }

  readonly authorize = ({ artifact }: AdmissionRequest, signal: AbortSignal) => {
    signal.throwIfAborted();
    const requested = captureDataArray(artifact.manifest.permissions, "Manifest permissions");
    const denied = requested.filter((permission) => !this.#allowed.has(permission));
    if (denied.length) throw new PermissionDeniedError(artifact.manifest.name, denied);
  };
}
