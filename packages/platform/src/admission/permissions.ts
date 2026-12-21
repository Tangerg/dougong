import { RecordedFailure, type Awaitable, type CancellationSignal } from 'dougong';
import { captureDataArray, isTrimmedText, synchronousValues } from 'dougong/advanced';
import type { ArtifactOrigin } from '../artifacts/artifact.js';
import { PlatformError, admissionPhase } from '../errors/platform-error.js';
import { permissionDeniedCode } from '../errors/error-codes.js';

export interface AdmissionRequest {
  readonly origin: ArtifactOrigin;
  readonly operation: 'load' | 'activate';
}

// Admission authorizes an attempt; it cannot constrain code already executing in the same realm.
export type Authorizer = (
  this: void,
  request: AdmissionRequest,
  signal: CancellationSignal,
) => Awaitable<void>;

export class PermissionDeniedError extends PlatformError<typeof permissionDeniedCode> {
  override readonly name: string = 'PermissionDeniedError';
  readonly [RecordedFailure.fields]: {
    readonly manifestName: string;
    readonly denied: ReadonlyArray<string>;
  };

  get fields() {
    return this[RecordedFailure.fields];
  }

  constructor(manifestName: string, denied: ReadonlyArray<string>) {
    if (!isTrimmedText(manifestName)) {
      throw new TypeError('PermissionDeniedError manifestName must be a non-empty trimmed string');
    }
    const immutableDenied = captureDataArray(denied, 'PermissionDeniedError denied permissions');
    for (const [index, permission] of immutableDenied.entries()) {
      if (!isTrimmedText(permission)) {
        throw new TypeError(
          `PermissionDeniedError denied permission at index ${index} must be a non-empty trimmed string`,
        );
      }
    }
    super(
      permissionDeniedCode,
      `Manifest '${manifestName}' was denied permissions: ${immutableDenied.join(', ')}`,
      { details: { outcome: 'rejected', phase: admissionPhase } },
    );
    this[RecordedFailure.fields] = Object.freeze({ manifestName, denied: immutableDenied });
  }
}

export function allowPermissions(allowed: Iterable<string> & object = []): Authorizer {
  if (!allowed || (typeof allowed !== 'object' && typeof allowed !== 'function')) {
    throw new TypeError('Allowed permissions must be an iterable object');
  }
  const permissions = new Set<string>();
  for (const permission of synchronousValues(allowed, 'Expected synchronous permission grants')) {
    if (!isTrimmedText(permission))
      throw new TypeError('Permission must be a non-empty trimmed string');
    permissions.add(permission);
  }
  return ({ origin }, signal) => {
    signal.throwIfAborted();
    const denied = origin.manifest.permissions.filter((permission) => !permissions.has(permission));
    if (denied.length) throw new PermissionDeniedError(origin.manifest.name, denied);
  };
}
