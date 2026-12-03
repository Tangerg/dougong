import { capturePlainRecord, recordFields } from "dougong/advanced";
import type { Awaitable, Group, Host } from "dougong";
import { PermissionSet, type Authorizer } from "../admission/permissions.js";
import { isConcreteVersion, isRegistrationIdPart } from "../artifacts/manifest.js";
import type { Loader } from "../loaders/loader.js";

export interface PlatformOptions<Reference> {
  readonly id: string;
  readonly host: Host;
  readonly group?: Group;
  readonly apiVersion: string;
  readonly loader: Loader<Reference>;
  readonly authorizer?: Authorizer;
  readonly onError?: (error: unknown) => Awaitable<void>;
}

export interface CapturedPlatformOptions<Reference> {
  readonly id: string;
  readonly apiVersion: string;
  readonly host: Host;
  readonly group: Group | undefined;
  readonly load: Loader<Reference>["load"];
  readonly authorize: Authorizer["authorize"];
  readonly report: (error: unknown) => void;
}

const optionFields = recordFields<PlatformOptions<unknown>>()(
  "id",
  "host",
  "group",
  "apiVersion",
  "loader",
  "authorizer",
  "onError",
);

export function capturePlatformOptions<Reference>(
  options: PlatformOptions<Reference>,
): CapturedPlatformOptions<Reference> {
  const declaration = capturePlainRecord(options, "Platform options", { fields: optionFields });
  const { id, host, group, apiVersion, loader, authorizer, onError } = declaration;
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
  const load = loader?.load;
  if (typeof load !== "function") throw new TypeError("Platform loader must implement load()");
  const policy = authorizer === undefined ? new PermissionSet() : authorizer;
  const authorize = policy?.authorize;
  if (typeof authorize !== "function")
    throw new TypeError("Platform authorizer must implement authorize()");
  if (onError !== undefined && typeof onError !== "function")
    throw new TypeError("Platform onError must be a function");
  return Object.freeze<CapturedPlatformOptions<Reference>>({
    id,
    apiVersion,
    host,
    group,
    load: (reference, signal) => Reflect.apply(load, loader, [reference, signal]),
    authorize: (request, signal) => Reflect.apply(authorize, policy, [request, signal]),
    // Console methods are namespace operations, so the default sink needs no receiver.
    report: createReporter(onError ?? console.error),
  });
}

// The reporter is a terminal sink: its failure is contained because observing a failure must not
// change the outcome of a committed operation, but its rejection must still be observed.
function createReporter(onError: (error: unknown) => unknown): (error: unknown) => void {
  return (error) => {
    try {
      void Promise.resolve(onError(error)).catch(() => undefined);
    } catch {
      // There is no lower reporting boundary.
    }
  };
}
