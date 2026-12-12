import type { Instance } from "./instance.js";

interface Retirement {
  readonly receipt: Promise<void>;
  readonly settled: Promise<void>;
}

// A provider stops only after every bound consumer has actually stopped. A failed consumer keeps
// its providers alive while independent branches continue to release.
export class Retirements {
  readonly #retirements = new WeakMap<Instance, Retirement>();
  readonly #reportReleaseFailure: (instance: Instance, error: unknown) => void;

  constructor(reportReleaseFailure: (instance: Instance, error: unknown) => void) {
    this.#reportReleaseFailure = reportReleaseFailure;
  }

  async release(targets: ReadonlyArray<Instance>) {
    const pending: Promise<void>[] = [];
    for (const instance of targets.toReversed()) {
      const current = this.#retirements.get(instance);
      if (current) {
        // The first release call owns its failure receipt; quarantine joins without duplicating it.
        pending.push(current.receipt.catch(() => undefined));
        continue;
      }
      if (instance.lifetime.phase === "disposed") continue;
      const retirement = this.#retire(instance, [...instance.consumers]);
      this.#retirements.set(instance, retirement);
      pending.push(retirement.receipt);
    }
    const outcomes = await Promise.allSettled(pending);
    return outcomes.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
  }

  // The receipt may settle before the actual work: a busy or blocked release reports later failures.
  #retire(instance: Instance, consumers: ReadonlyArray<Instance>): Retirement {
    const completion = Promise.withResolvers<void>();
    let deferred = false;
    const deferReceipt = () => {
      deferred = true;
      completion.resolve();
    };
    // Register every branch before looking up joins, including bindings across generations.
    const settled = Promise.resolve().then(async () => {
      if (consumers.length) {
        const dependents = consumers.map((consumer) => this.#retirements.get(consumer));
        void Promise.allSettled(dependents.map((dependent) => dependent?.receipt)).then(() => {
          // A failed receipt cannot hold the quarantine report open until actual work settles.
          if (consumers.some((consumer) => consumer.lifetime.phase !== "disposed")) deferReceipt();
        });
        await Promise.allSettled(
          consumers.map((consumer, index) => dependents[index]?.settled ?? consumer.settled),
        );
        if (consumers.some((consumer) => consumer.lifetime.phase !== "disposed")) return;
      }

      const busy = instance.lifetime.busy;
      const release = instance.lifetime.stop();
      if (busy) deferReceipt();
      const releaseOutcome = release.then(
        () => {
          completion.resolve();
          return { status: "fulfilled" } as const;
        },
        (error: unknown) => {
          if (deferred) this.#reportReleaseFailure(instance, error);
          else completion.reject(error);
          return { status: "rejected", reason: error } as const;
        },
      );
      try {
        await instance.settled;
      } catch (error) {
        const outcome = await releaseOutcome;
        if (outcome.status === "fulfilled" || outcome.reason !== error)
          this.#reportReleaseFailure(instance, error);
        throw error;
      }
      await releaseOutcome;
    });
    void settled.then(completion.resolve, completion.reject);
    return Object.freeze({
      receipt: Object.freeze(completion.promise),
      settled: Object.freeze(settled),
    });
  }
}
