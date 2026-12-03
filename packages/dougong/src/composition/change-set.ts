import {
  DougongError,
  quarantinedHost,
  changeConsumedCode,
  changeForeignCode,
  groupForeignCode,
  installationForeignCode,
} from "../errors/dougong-error.js";
import { captureConfiguration, type ConfigurationValue } from "./configuration.js";
import type { AnyPlugin } from "./plugin.js";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { assertTrimmedText } from "../primitives/text.js";
import type {
  ChangeSet,
  Group,
  Installation,
  InstallationArguments,
  InstallationOptions,
  InstallationReplacement,
} from "./declarations.js";
import {
  PendingInstallations,
  captureInstallationDeclaration,
  type StagedInstallationDeclaration,
  InstallationRecord,
} from "./installation.js";

const installationOptionFields = recordFields<InstallationOptions>()(
  "id",
  "configuration",
  "origin",
  "group",
);
const installationReplacementFields = recordFields<InstallationReplacement>()(
  "plugin",
  "configuration",
  "origin",
);

export type ChangeOperation =
  | {
      readonly kind: "install" | "replace";
      readonly installation: InstallationRecord;
      readonly declaration: StagedInstallationDeclaration;
    }
  | {
      readonly kind: "configure";
      readonly installation: InstallationRecord;
      readonly configuration: ConfigurationValue | undefined;
    }
  | { readonly kind: "remove"; readonly installation: InstallationRecord }
  | { readonly kind: "group"; readonly group: Group; readonly parent: Group | undefined }
  | { readonly kind: "removeGroup"; readonly group: Group };

// A consumed draft releases its operations but remains distinguishable from a foreign ChangeSet.
type DraftState = Map<InstallationRecord | Group, ChangeOperation> | null;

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
    this.#drafts().set(draft.handle, new Map());
    return draft.handle;
  }

  take(change: ChangeSet): ReadonlyArray<ChangeOperation> {
    const drafts = this.#drafts();
    const state = drafts.get(change);
    if (state === undefined)
      throw new DougongError(changeForeignCode, "ChangeSet belongs to another Host");
    if (state === null) throw changeSetPlanned();
    drafts.set(change, null);
    return Object.freeze([...state.values()]);
  }

  requireOpen(change: ChangeSet) {
    const state = this.#drafts().get(change);
    if (!state) throw changeSetPlanned();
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
    } satisfies Readonly<Group>) as Group;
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
    configure: this.configure.bind(this),
    replace: this.replace.bind(this),
    remove: this.remove.bind(this),
    group: this.group.bind(this),
    removeGroup: this.removeGroup.bind(this),
  } satisfies Readonly<ChangeSet>) as ChangeSet;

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

  configure(installation: object, configuration: unknown) {
    this.#requireOpen();
    const record = this.#authority.resolveInstallation(installation);
    this.#stage({
      kind: "configure",
      installation: record,
      configuration: captureConfiguration(configuration),
    });
  }

  replace(installation: object, replacement: unknown) {
    this.#requireOpen();
    const record = this.#authority.resolveInstallation(installation);
    const input = capturePlainRecord(replacement, "Installation replacement", {
      fields: installationReplacementFields,
    });
    const declaration = captureInstallationDeclaration(
      input.plugin,
      input.configuration,
      input.origin,
    );
    this.#stage({ kind: "replace", installation: record, declaration });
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
    const operations = this.#requireOpen();
    const target = "group" in operation ? operation.group : operation.installation;
    if (operations.has(target)) throw new TypeError("A target can appear only once in a ChangeSet");
    operations.set(target, Object.freeze(operation));
  }

  #requireOpen() {
    return this.#authority.requireOpen(this.handle);
  }
}
