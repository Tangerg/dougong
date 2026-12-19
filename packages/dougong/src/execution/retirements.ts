import type { Instance, InstanceEnvironment } from "./instance.js";
import { ReleaseFailure, type ReleaseOutcome } from "../lifetime/release-failure.js";

interface Retirement {
  readonly receipt: Promise<ReleaseOutcome>;
  readonly settled: Promise<void>;
}

// A provider stops only after every bound consumer has actually stopped. A failed consumer keeps
// its providers alive while independent branches continue to release.
export class Retirements {
  readonly #retirements = new WeakMap<Instance, Retirement>();
  readonly #reportReleaseFailure: InstanceEnvironment["unjoinedFailure"];

  constructor(reportReleaseFailure: InstanceEnvironment["unjoinedFailure"]) {
    this.#reportReleaseFailure = reportReleaseFailure;
  }

  async release(targets: ReadonlyArray<Instance>) {
    const pending: Promise<ReleaseOutcome>[] = [];
    for (const instance of targets.toReversed()) {
      const current = this.#retirements.get(instance);
      if (current) {
        // The first release call owns its failure receipt; quarantine joins without duplicating it.
        pending.push(current.receipt.then(() => undefined));
        continue;
      }
      if (instance.lifetime.phase === "disposed") continue;
      const retirement = this.#retire(instance, [...instance.consumers]);
      this.#retirements.set(instance, retirement);
      pending.push(retirement.receipt);
    }
    const outcomes = await Promise.all(pending);
    return outcomes.filter((failure) => failure !== undefined);
  }

  // The receipt may settle before the actual work: a busy or blocked release reports later failures.
  #retire(instance: Instance, consumers: ReadonlyArray<Instance>): Retirement {
    const completion = Promise.withResolvers<ReleaseOutcome>();
    let deferred = false;
    const deferReceipt = () => {
      deferred = true;
      completion.resolve();
    };
    // Register every branch before looking up joins, including bindings across generations.
    const settled = Promise.resolve().then(async () => {
      if (consumers.length) {
        const dependents = consumers.map((consumer) => this.#retirements.get(consumer));
        void Promise.all(dependents.map((dependent) => dependent?.receipt)).then(() => {
          // A failed receipt cannot hold the quarantine report open until actual work settles.
          if (consumers.some((consumer) => consumer.lifetime.phase !== "disposed")) deferReceipt();
        });
        await Promise.allSettled(
          consumers.map(
            (consumer, index) => dependents[index]?.settled ?? consumer.lifetime.settled,
          ),
        );
        if (consumers.some((consumer) => consumer.lifetime.phase !== "disposed")) return;
      }

      const busy = instance.lifetime.busy;
      const release = instance.lifetime.retire();
      if (busy) deferReceipt();
      const failure = (await release)?.claim();
      if (!deferred) completion.resolve(failure);
      else if (failure) this.#reportReleaseFailure(instance, failure);
      await instance.lifetime.settled;
    });
    void settled.then(completion.resolve, (error: unknown) =>
      completion.resolve(new ReleaseFailure(error)),
    );
    return Object.freeze({
      receipt: Object.freeze(completion.promise),
      settled: Object.freeze(settled),
    });
  }
}
