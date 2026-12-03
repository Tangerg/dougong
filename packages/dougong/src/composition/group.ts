import type { Group, HandleFields } from "./declarations.js";

export class GroupNode {
  readonly id: string;
  readonly parent: GroupNode | undefined;
  readonly facade: Group;

  constructor(id: string, parent: GroupNode | undefined) {
    this.id = id;
    this.parent = parent;
    this.facade = Object.freeze({
      id,
      parentId: parent?.id,
    } satisfies HandleFields<Group>) as Group;
    Object.freeze(this);
  }

  get parentId() {
    return this.parent?.id;
  }
}
