import {
  DougongError,
  quarantinedHost,
  changeConsumedCode,
  changeForeignCode,
} from "../contracts/errors.js";
import { captureConfiguration, type ConfigurationValue } from "./configuration.js";
import { capturePlugin, type AnyPlugin, type CapturedPlugin } from "./plugin.js";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { assertTrimmedText } from "../primitives/text.js";
import type {
  ChangeSet,
  Group,
  Installation,
  InstallationArguments,
  InstallationOptions,
  InstallationOrigin,
  InstallationUpdate,
} from "./declarations.js";
import {
  PendingInstallations,
  captureInstallationDeclaration,
  captureOrigin,
  type InstallationDeclaration,
  type InstallationRecord,
} from "./installation.js";
import type { GroupNode } from "./group.js";

const installationOptionFields = recordFields<InstallationOptions>()(
  "id",
  "configuration",
  "origin",
  "group",
);
const installationUpdateFields = recordFields<InstallationUpdate>()(
  "plugin",
  "configuration",
  "origin",
);

export type CapturedInstallationUpdate =
  | {
      readonly kind: "replace";
      readonly plugin: CapturedPlugin;
      readonly origin: InstallationOrigin | undefined;
      // Absence retains the captured input; an envelope holding undefined clears it.
      readonly configuration: { readonly value: ConfigurationValue | undefined } | undefined;
    }
  | { readonly kind: "configure"; readonly configuration: ConfigurationValue | undefined };

export type ChangeOperation =
  | {
      readonly kind: "install";
      readonly installation: InstallationRecord;
      readonly declaration: InstallationDeclaration;
    }
  | {
      readonly kind: "update";
      readonly installation: InstallationRecord;
      readonly update: CapturedInstallationUpdate;
    }
  | { readonly kind: "remove"; readonly installation: InstallationRecord }
  | { readonly kind: "group"; readonly group: GroupNode }
  | { readonly kind: "removeGroup"; readonly group: GroupNode };

export interface ChangePort {
  readonly createInstallation: (id: string, group: GroupNode | undefined) => InstallationRecord;
  readonly resolveInstallation: (installation: object) => InstallationRecord;
  readonly createGroup: (id: string, parent: GroupNode | undefined) => GroupNode;
  readonly resolveGroup: (group: object) => GroupNode;
}

// A planned draft keeps only its marker so reuse is distinguishable from a foreign ChangeSet.
type DraftState =
  | {
      readonly phase: "open";
      readonly operations: ChangeOperation[];
      readonly targets: Set<InstallationRecord | GroupNode>;
    }
  | { readonly phase: "planned" };

const plannedDraft: DraftState = Object.freeze({ phase: "planned" });

type ChangeSetsState =
  | { readonly phase: "open"; readonly drafts: WeakMap<ChangeSet, DraftState> }
  | { readonly phase: "closed"; readonly revision: number };

export class ChangeSets {
  #state: ChangeSetsState = { phase: "open", drafts: new WeakMap() };
  readonly #pending = new PendingInstallations();
  readonly #port: ChangePort;

  constructor(port: ChangePort) {
    this.#port = port;
  }

  create(): ChangeSet {
    const draft = new ChangeSetDraft(this, this.#port);
    this.#drafts().set(draft.handle, {
      phase: "open",
      operations: [],
      targets: new Set(),
    });
    return draft.handle;
  }

  take(change: ChangeSet): ReadonlyArray<ChangeOperation> {
    const drafts = this.#drafts();
    const state = drafts.get(change);
    if (!state) throw new DougongError(changeForeignCode, "ChangeSet belongs to another Host");
    if (state.phase === "planned") throw changeSetPlanned();
    drafts.set(change, plannedDraft);
    return Object.freeze(state.operations);
  }

  requireOpen(change: ChangeSet) {
    const state = this.#drafts().get(change);
    if (state?.phase !== "open") throw changeSetPlanned();
    return state;
  }

  track(installation: InstallationRecord) {
    this.#pending.attach(installation);
  }

  close(revision: number) {
    this.#state = { phase: "closed", revision };
    this.#pending.retire();
  }

  #drafts() {
    const state = this.#state;
    if (state.phase === "closed") throw quarantinedHost(state.revision);
    return state.drafts;
  }
}

function changeSetPlanned() {
  return new DougongError(changeConsumedCode, "ChangeSet has already been planned");
}

class ChangeSetDraft {
  readonly #authority: ChangeSets;
  readonly #port: ChangePort;
  readonly handle: ChangeSet = Object.freeze({
    install: this.install.bind(this),
    update: this.update.bind(this),
    remove: this.remove.bind(this),
    group: this.group.bind(this),
    removeGroup: this.removeGroup.bind(this),
  });

  constructor(authority: ChangeSets, port: ChangePort) {
    this.#authority = authority;
    this.#port = port;
    Object.freeze(this);
  }

  install<Arguments extends readonly [plugin: AnyPlugin, options: unknown]>(
    ...[plugin, options]: Arguments & NoInfer<InstallationArguments<Arguments[0]>>
  ): Installation<Arguments[0]> {
    this.#requireOpen();
    const input = capturePlainRecord(options, "Installation options", {
      fields: installationOptionFields,
    });
    assertTrimmedText(input.id, "Installation id");
    const group =
      input.group === undefined ? undefined : this.#port.resolveGroup(input.group as object);
    const declaration = captureInstallationDeclaration(plugin, input.configuration, input.origin);
    this.#requireOpen();
    const installation = this.#port.createInstallation(input.id, group);
    this.#stage({ kind: "install", installation, declaration });
    return installation.facade as unknown as Installation<Arguments[0]>;
  }

  update(installation: object, update: unknown) {
    this.#requireOpen();
    const input = capturePlainRecord(update, "Installation update", {
      fields: installationUpdateFields,
    });
    const hasPlugin = Object.hasOwn(input, "plugin");
    const hasConfiguration = Object.hasOwn(input, "configuration");
    if (!hasPlugin && !hasConfiguration)
      throw new TypeError("Installation update requires plugin or configuration");
    if (!hasPlugin && Object.hasOwn(input, "origin"))
      throw new TypeError("Origin can only change with its Plugin");
    const replacement: CapturedInstallationUpdate = hasPlugin
      ? {
          kind: "replace",
          plugin: capturePlugin(input.plugin),
          origin: captureOrigin(input.origin),
          configuration: hasConfiguration
            ? Object.freeze({ value: captureConfiguration(input.configuration) })
            : undefined,
        }
      : { kind: "configure", configuration: captureConfiguration(input.configuration) };
    const record = this.#port.resolveInstallation(installation);
    this.#stage({ kind: "update", installation: record, update: Object.freeze(replacement) });
  }

  remove<Declaration extends AnyPlugin>(installation: Installation<Declaration>) {
    this.#requireOpen();
    const record = this.#port.resolveInstallation(installation);
    this.#stage({ kind: "remove", installation: record });
  }

  group(id: string, parent?: Group) {
    this.#requireOpen();
    assertTrimmedText(id, "Group id");
    const group = this.#port.createGroup(
      id,
      parent === undefined ? undefined : this.#port.resolveGroup(parent),
    );
    this.#stage({ kind: "group", group });
    return group.facade;
  }

  removeGroup(group: Group) {
    this.#requireOpen();
    const record = this.#port.resolveGroup(group);
    this.#stage({ kind: "removeGroup", group: record });
  }

  #stage(operation: ChangeOperation) {
    const { targets, operations } = this.#requireOpen();
    const target = "group" in operation ? operation.group : operation.installation;
    if (targets.has(target)) throw new TypeError("A target can appear only once in a ChangeSet");
    if (operation.kind === "install") this.#authority.track(operation.installation);
    targets.add(target);
    operations.push(Object.freeze(operation));
  }

  #requireOpen() {
    return this.#authority.requireOpen(this.handle);
  }
}
