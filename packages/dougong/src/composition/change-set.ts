import {
  DougongError,
  quarantinedHost,
  changeConsumedCode,
  changeForeignCode,
  groupForeignCode,
  installationForeignCode,
} from "../errors/dougong-error.js";
import { captureConfiguration, type ConfigurationValue } from "./configuration.js";
import { requireCapturedPlugin, type AnyPlugin, type CapturedPlugin } from "./plugin.js";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { assertTrimmedText } from "../primitives/text.js";
import type {
  ChangeSet,
  Group,
  HandleFields,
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
  InstallationRecord,
} from "./installation.js";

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
  | { readonly kind: "group"; readonly group: Group; readonly parent: Group | undefined }
  | { readonly kind: "removeGroup"; readonly group: Group };

// A planned draft keeps only its marker so reuse is distinguishable from a foreign ChangeSet.
type DraftState =
  | {
      readonly phase: "open";
      readonly operations: ChangeOperation[];
      readonly targets: Set<InstallationRecord | Group>;
    }
  | { readonly phase: "planned" };

const plannedDraft: DraftState = Object.freeze({ phase: "planned" });

type ChangeSetsState =
  | { readonly phase: "open"; readonly drafts: WeakMap<ChangeSet, DraftState> }
  | { readonly phase: "closed"; readonly revision: number };

export class ChangeSets {
  #state: ChangeSetsState = { phase: "open", drafts: new WeakMap() };
  readonly #pending = new PendingInstallations();
  readonly #installations = new WeakMap<object, InstallationRecord>();
  readonly #groups = new WeakSet<Group>();

  create(): ChangeSet {
    const draft = new ChangeSetDraft(this);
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

  createInstallation(id: string, group: Group | undefined) {
    const record = new InstallationRecord(id, group);
    this.#installations.set(record.facade, record);
    this.#pending.attach(record);
    return record;
  }

  resolveInstallation(handle: object) {
    const record = this.#installations.get(handle);
    if (!record)
      throw new DougongError(installationForeignCode, "Installation belongs to another Host");
    return record;
  }

  createGroup(id: string, parent: Group | undefined) {
    if (parent !== undefined) this.requireGroup(parent);
    const group = Object.freeze({
      id,
      parentId: parent?.id,
    } satisfies HandleFields<Group>) as Group;
    this.#groups.add(group);
    return group;
  }

  requireGroup(value: unknown) {
    const group = value as Group;
    if (!this.#groups.has(group))
      throw new DougongError(groupForeignCode, "Group belongs to another Host");
    return group;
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
  readonly handle: ChangeSet = Object.freeze({
    install: this.install.bind(this),
    update: this.update.bind(this),
    remove: this.remove.bind(this),
    group: this.group.bind(this),
    removeGroup: this.removeGroup.bind(this),
  });

  constructor(authority: ChangeSets) {
    this.#authority = authority;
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
    const group = input.group === undefined ? undefined : this.#authority.requireGroup(input.group);
    const declaration = captureInstallationDeclaration(plugin, input.configuration, input.origin);
    this.#requireOpen();
    const installation = this.#authority.createInstallation(input.id, group);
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
          plugin: requireCapturedPlugin(input.plugin),
          origin: captureOrigin(input.origin),
          configuration: hasConfiguration
            ? Object.freeze({ value: captureConfiguration(input.configuration) })
            : undefined,
        }
      : { kind: "configure", configuration: captureConfiguration(input.configuration) };
    const record = this.#authority.resolveInstallation(installation);
    this.#stage({ kind: "update", installation: record, update: Object.freeze(replacement) });
  }

  remove<Declaration extends AnyPlugin>(installation: Installation<Declaration>) {
    this.#requireOpen();
    const record = this.#authority.resolveInstallation(installation);
    this.#stage({ kind: "remove", installation: record });
  }

  group(id: string, parent?: Group) {
    this.#requireOpen();
    assertTrimmedText(id, "Group id");
    const group = this.#authority.createGroup(id, parent);
    this.#stage({ kind: "group", group, parent });
    return group;
  }

  removeGroup(group: Group) {
    this.#requireOpen();
    this.#stage({ kind: "removeGroup", group: this.#authority.requireGroup(group) });
  }

  #stage(operation: ChangeOperation) {
    const { targets, operations } = this.#requireOpen();
    const target = "group" in operation ? operation.group : operation.installation;
    if (targets.has(target)) throw new TypeError("A target can appear only once in a ChangeSet");
    targets.add(target);
    operations.push(Object.freeze(operation));
  }

  #requireOpen() {
    return this.#authority.requireOpen(this.handle);
  }
}
