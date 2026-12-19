import type {
  Group,
  Installation,
  InstallationDeclaration,
  InstallationOrigin,
  InstallationState,
} from "./declarations.js";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { requireCapturedPlugin, type CapturedPlugin } from "./plugin.js";
import {
  captureConfiguration,
  captureConfigurationRecord,
  type ConfigurationValue,
} from "./configuration.js";

export interface PluginSource {
  readonly plugin: CapturedPlugin;
  readonly origin: InstallationOrigin | undefined;
}

export interface StagedInstallationDeclaration extends PluginSource {
  readonly configurationInput: ConfigurationValue | undefined;
}

export interface ResolvedInstallationDeclaration extends PluginSource {
  readonly configuration: ConfigurationValue | undefined;
}

export function installationIds(records: Iterable<InstallationRecord>): ReadonlyArray<string> {
  return Object.freeze(Array.from(records, (record) => record.id));
}

const declarationFields = recordFields<InstallationDeclaration>()(
  "plugin",
  "configuration",
  "origin",
);

export function captureInstallationDeclaration(value: unknown): StagedInstallationDeclaration {
  const { plugin, configuration, origin } = capturePlainRecord(value, "Installation declaration", {
    fields: declarationFields,
  });
  return Object.freeze({
    plugin: requireCapturedPlugin(plugin),
    configurationInput: captureConfiguration(configuration),
    origin:
      origin === undefined ? undefined : captureConfigurationRecord(origin, "Installation origin"),
  });
}

export interface InstallationReader {
  statusOf(record: InstallationRecord): InstallationState;
  originOf(record: InstallationRecord): InstallationOrigin | undefined;
}

type InstallationProjection = Pick<Installation, "status" | "origin"> | InstallationReader;
const removed = { status: "removed", origin: undefined } as const;

// Pending identities share only an inert status cell, never the Host or a candidate declaration.
export class PendingInstallations {
  readonly origin = undefined;
  #status: "pending" | "removed" = "pending";

  get status() {
    return this.#status;
  }

  retire() {
    this.#status = "removed";
  }
}

class InstallationHandle {
  readonly id: string;
  readonly groupId: string | undefined;
  readonly #record: InstallationRecord;

  constructor(record: InstallationRecord) {
    this.id = record.id;
    this.groupId = record.groupId;
    this.#record = record;
  }

  get status() {
    return this.#record.status;
  }

  get origin() {
    return this.#record.origin;
  }
}

Object.freeze(InstallationHandle.prototype);

// A pending draft or Plan hands the identity to the Engine. Removed and quarantined
// identities retain only their terminal data, never a live reader.
export class InstallationRecord {
  readonly id: string;
  readonly group: Group | undefined;
  readonly facade: Installation;
  #projection: InstallationProjection;

  constructor(id: string, group: Group | undefined, pending: PendingInstallations) {
    this.#projection = pending;
    this.id = id;
    this.group = group;
    this.facade = Object.freeze(
      new InstallationHandle(this) satisfies Readonly<Installation>,
    ) as Installation;
  }

  get groupId() {
    return this.group?.id;
  }

  get status(): InstallationState {
    const source = this.#projection;
    return "status" in source ? source.status : source.statusOf(this);
  }

  get origin(): InstallationOrigin | undefined {
    const source = this.#projection;
    return "origin" in source ? source.origin : source.originOf(this);
  }

  projectFrom(projection: InstallationProjection) {
    this.#projection = projection;
  }

  remove() {
    this.#projection = removed;
  }
}
