import { batchSnapshotNotifications } from '../observation/snapshot-view.js';
import type { Lifetime } from './lifetime.js';

// The listeners and contributions of one Instance. They become visible together when the Engine
// commits it, and at once afterwards.
export class Publications {
  #staged: Set<() => void> | undefined = new Set();

  get committed() {
    return !this.#staged;
  }

  add(owner: Lifetime, publish: () => void, withdraw: () => void): Disposable {
    // An observer can shut the owner down, which must not leave a withdrawn publication visible.
    return batchSnapshotNotifications(() => {
      const publication = owner.registerPublication(() => {
        this.#staged?.delete(publish);
        withdraw();
      });
      if (this.#staged) this.#staged.add(publish);
      else publish();
      return publication;
    });
  }

  commit() {
    const staged = this.#staged!;
    this.#staged = undefined;
    for (const publish of staged) publish();
  }
}
