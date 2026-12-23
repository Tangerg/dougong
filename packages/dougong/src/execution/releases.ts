import type { Instance } from './instance.js';

// A provider stops only after every Instance bound to it has stopped. A failed consumer keeps its
// providers, while independent branches still release.
export class Releases {
  #running = 0;
  #settlement: PromiseWithResolvers<void> | undefined;

  // Settles when nothing else can finish in time: every release that could start has ended or
  // passed its deadline.
  release(instances: ReadonlyArray<Instance>): Promise<void> {
    // The request counts until it starts in a later turn, after the failure that caused it is recorded.
    this.#running++;
    void Promise.resolve().then(() => {
      for (const instance of instances) {
        if (instance.releasing) continue;
        instance.releasing = true;
        if (!instance.consumers) this.#start(instance);
      }
      this.#finish();
    });
    return this.settled();
  }

  settled(): Promise<void> {
    if (!this.#running) return Promise.resolve();
    return (this.#settlement ??= Promise.withResolvers<void>()).promise;
  }

  #start({ lifetime, providers }: Instance) {
    // A borrower may be waiting for the command that waits here, so its release is never joined.
    const joined = !lifetime.busy;
    if (joined) this.#running++;
    const completion = lifetime.retire();
    void lifetime.settled.then(() => {
      if (lifetime.phase !== 'disposed') return;
      for (const provider of providers)
        if (!--provider.consumers && provider.releasing) this.#start(provider);
    });
    if (joined) void completion.then(() => this.#finish());
  }

  #finish() {
    if (--this.#running) return;
    this.#settlement?.resolve();
    this.#settlement = undefined;
  }
}
