import type {
  HandleFields,
  Installation,
  InstallationOrigin,
  InstallationState,
} from "./declarations.js";
import { capturePlugin, type AnyPlugin, type CapturedPlugin } from "./plugin.js";
import {
  captureConfiguration,
  captureConfigurationRecord,
  type ConfigurationValue,
} from "./configuration.js";
import type { GroupNode } from "./group.js";

export interface InstallationDeclaration {
  readonly plugin: CapturedPlugin;
  readonly configurationInput: ConfigurationValue | undefined;
  readonly origin: InstallationOrigin | undefined;
}

export interface ResolvedInstallationDeclaration extends InstallationDeclaration {
  readonly configuration: ConfigurationValue | undefined;
}

export function installationIds(records: Iterable<InstallationRecord>): ReadonlyArray<string> {
  return Object.freeze(Array.from(records, (record) => record.id));
}

export function captureInstallationDeclaration(
  plugin: AnyPlugin,
  configuration: unknown,
  origin: unknown,
): InstallationDeclaration {
  return Object.freeze({
    plugin: capturePlugin(plugin),
    configurationInput: captureConfiguration(configuration),
    origin: captureOrigin(origin),
  });
}

export function captureOrigin(value: unknown): InstallationOrigin | undefined {
  return value === undefined ? undefined : captureConfigurationRecord(value, "Installation origin");
}

interface InstallationProjection {
  readonly status: InstallationState;
  readonly origin: InstallationOrigin | undefined;
}

// Pending identities share only an inert status cell, never the Host or a candidate declaration.
export class PendingInstallations {
  readonly #projection: { status: "pending" | "removed"; origin: undefined } = {
    status: "pending",
    origin: undefined,
  };
  attach(installation: InstallationRecord) {
    installation.projectFrom(this.#projection);
  }
  retire() {
    this.#projection.status = "removed";
  }
}

// The status projection is read through whichever owner currently holds this identity:
// a pending draft or Plan, then the Engine; a terminal projection remains after the last owner leaves.
export class InstallationRecord {
  readonly id: string;
  readonly group: GroupNode | undefined;
  readonly facade: Installation;
  #projection: InstallationProjection = { status: "pending", origin: undefined };

  constructor(id: string, group: GroupNode | undefined) {
    this.id = id;
    this.group = group;
    const record = this;
    this.facade = Object.freeze({
      id,
      groupId: group?.id,
      get status() {
        return record.#projection.status;
      },
      get origin() {
        return record.#projection.origin;
      },
    } satisfies HandleFields<Installation>) as Installation;
  }

  get groupId() {
    return this.group?.id;
  }

  projectFrom(projection: InstallationProjection) {
    this.#projection = projection;
  }
}
