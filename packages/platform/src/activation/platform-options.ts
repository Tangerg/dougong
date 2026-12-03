import { capturePlainRecord, recordFields } from "dougong/advanced";
import type { Awaitable, Group, Host } from "dougong";
import { allowPermissions, type Authorizer } from "../admission/permissions.js";
import { isConcreteVersion, isRegistrationIdPart } from "../artifacts/manifest.js";
import type { Loader } from "../loaders/loader.js";

export interface PlatformOptions<Reference> {
  readonly id: string;
  readonly host: Host;
  readonly group?: Group;
  readonly apiVersion: string;
  readonly load: Loader<Reference>;
  readonly authorize?: Authorizer;
  readonly onError?: (error: unknown) => Awaitable<void>;
}

const optionFields = recordFields<PlatformOptions<unknown>>()(
  "id",
  "host",
  "group",
  "apiVersion",
  "load",
  "authorize",
  "onError",
);

export function capturePlatformOptions<Reference>(options: PlatformOptions<Reference>) {
  const declaration = capturePlainRecord(options, "Platform options", { fields: optionFields });
  const {
    id,
    host,
    group,
    apiVersion,
    load,
    authorize = allowPermissions(),
    onError,
  } = declaration;
  if (!isRegistrationIdPart(id))
    throw new TypeError("Platform id must be a non-empty trimmed Unicode identifier");
  if (!isConcreteVersion(apiVersion))
    throw new TypeError("Platform apiVersion must be a semantic version");
  if (
    !host ||
    typeof host.change !== "function" ||
    typeof host.plan !== "function" ||
    typeof host.apply !== "function" ||
    typeof host.group !== "function" ||
    !host.diagnostics
  ) {
    throw new TypeError("Platform host must implement planning, execution and inspection");
  }
  if (group !== undefined && host.group(group.id) !== group)
    throw new TypeError("Platform Group must be committed in its Host");
  if (typeof load !== "function") throw new TypeError("Platform load must be a function");
  if (typeof authorize !== "function") throw new TypeError("Platform authorize must be a function");
  if (onError !== undefined && typeof onError !== "function")
    throw new TypeError("Platform onError must be a function");
  return Object.freeze({
    id,
    apiVersion,
    host,
    group,
    load,
    authorize,
    // Console methods are namespace operations, so the default sink needs no receiver.
    report: createReporter(onError ?? console.error),
  });
}

function createReporter(onError: (error: unknown) => unknown): (error: unknown) => void {
  return (error) => {
    try {
      void Promise.resolve(onError(error)).catch(() => undefined);
    } catch {
      // There is no lower reporting boundary.
    }
  };
}
