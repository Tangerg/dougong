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

interface PluginSource {
  readonly plugin: CapturedPlugin;
  readonly origin: InstallationOrigin | undefined;
}

export interface StagedInstallationDeclaration extends PluginSource {
  readonly configurationInput: ConfigurationValue | undefined;
}

export type GraphDeclaration = StagedInstallationDeclaration | ResolvedInstallationDeclaration;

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
  readonly group: Group | undefined;
  readonly facade: Installation;
  #projection: InstallationProjection = { status: "pending", origin: undefined };

  constructor(id: string, group: Group | undefined) {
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
    } satisfies Readonly<Installation>) as Installation;
  }

  get groupId() {
    return this.group?.id;
  }

  projectFrom(projection: InstallationProjection) {
    this.#projection = projection;
  }
}
