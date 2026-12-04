import { capturePlainRecord, recordFields } from "dougong/advanced";
import type { Group, Host } from "dougong";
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
}

const optionFields = recordFields<PlatformOptions<unknown>>()(
  "id",
  "host",
  "group",
  "apiVersion",
  "load",
  "authorize",
);

export function capturePlatformOptions<Reference>(options: PlatformOptions<Reference>) {
  const declaration = capturePlainRecord(options, "Platform options", { fields: optionFields });
  const { id, host, group, apiVersion, load, authorize = allowPermissions() } = declaration;
  if (!isRegistrationIdPart(id))
    throw new TypeError("Platform id must be a non-empty trimmed Unicode identifier");
  if (!isConcreteVersion(apiVersion))
    throw new TypeError("Platform apiVersion must be a semantic version");
  const reportError = host?.reportError;
  if (
    typeof reportError !== "function" ||
    typeof host.change !== "function" ||
    typeof host.plan !== "function" ||
    typeof host.apply !== "function" ||
    typeof host.group !== "function" ||
    typeof host.diagnostics?.version !== "function" ||
    typeof host.diagnostics.subscribe !== "function"
  ) {
    throw new TypeError(
      "Platform host must implement planning, execution, inspection and error reporting",
    );
  }
  if (group !== undefined && host.group(group.id) !== group)
    throw new TypeError("Platform Group must be committed in its Host");
  if (typeof load !== "function") throw new TypeError("Platform load must be a function");
  if (typeof authorize !== "function") throw new TypeError("Platform authorize must be a function");
  return Object.freeze({ id, apiVersion, host, group, load, authorize, reportError });
}
