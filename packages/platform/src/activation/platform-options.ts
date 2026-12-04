import { capturePlainRecord, recordFields } from "dougong/advanced";
import type { Group, Host } from "dougong";
import { allowPermissions, type Authorizer } from "../admission/permissions.js";
import { isConcreteVersion, isRegistrationIdPart } from "../artifacts/manifest.js";
import type { Loader } from "../loaders/loader.js";

type DeliveryHost = Pick<
  Host,
  "change" | "plan" | "apply" | "group" | "status" | "stateRevision" | "diagnostics" | "reportError"
>;

export interface PlatformOptions<Reference> {
  readonly id: string;
  readonly host: DeliveryHost;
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
  const { id, group, apiVersion, load, authorize = allowPermissions() } = declaration;
  if (!isRegistrationIdPart(id))
    throw new TypeError("Platform id must be a non-empty trimmed Unicode identifier");
  if (!isConcreteVersion(apiVersion))
    throw new TypeError("Platform apiVersion must be a semantic version");
  const host = captureDeliveryHost(declaration.host);
  if (group !== undefined && host.group(group.id) !== group)
    throw new TypeError("Platform Group must be committed in its Host");
  if (typeof load !== "function") throw new TypeError("Platform load must be a function");
  if (typeof authorize !== "function") throw new TypeError("Platform authorize must be a function");
  return Object.freeze({ id, apiVersion, host, group, load, authorize });
}

function captureDeliveryHost(host: DeliveryHost): DeliveryHost {
  const { change, plan, apply, group, reportError } = host;
  if (
    typeof reportError !== "function" ||
    typeof change !== "function" ||
    typeof plan !== "function" ||
    typeof apply !== "function" ||
    typeof group !== "function"
  ) {
    throw new TypeError(
      "Platform host must implement planning, execution, inspection and error reporting",
    );
  }
  return Object.freeze({
    change: change.bind(host),
    plan: plan.bind(host),
    apply: apply.bind(host),
    group: group.bind(host),
    reportError,
    diagnostics: host.diagnostics,
    get status() {
      return host.status;
    },
    get stateRevision() {
      return host.stateRevision;
    },
  });
}
