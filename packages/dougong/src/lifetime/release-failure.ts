import { RecordedFailure } from "../errors/recorded-failure.js";

export type ReleaseOutcome = ReleaseFailure | void;

export function throwReleaseFailure(failure: ReleaseOutcome) {
  if (failure) throw failure.reason;
}

const unresolvedMessage = "Lifetime has unresolved cleanup obligations";

// A thrown object can be shared across resources. Each occurrence owns its own recording.
export class ReleaseFailure {
  readonly reason: unknown;
  #pending: ReleaseFailure[] | (() => void) | undefined;
  #recording: RecordedFailure | AggregateError | undefined;
  #unreported: ReleaseFailure | undefined = this;

  constructor(reason: unknown, recorded?: () => void) {
    this.reason = reason;
    this.#pending = recorded;
  }

  static #aggregate(failures: ReleaseFailure[]) {
    const reasons = failures.map((failure) => failure.reason);
    const group = new ReleaseFailure(new AggregateError(reasons, unresolvedMessage));
    group.#pending = failures;
    return group;
  }

  static group(failures: ReleaseFailure[]) {
    const group = ReleaseFailure.#aggregate(failures);
    if (failures.some((failure) => failure.#unreported !== failure)) {
      const pending = failures.flatMap((failure) => failure.claim() ?? []);
      group.#unreported = pending.length ? ReleaseFailure.#aggregate(pending) : undefined;
    }
    return group;
  }

  // A child can already have delivered its failure before a parent starts shutdown.
  claim() {
    const pending = this.#unreported;
    this.#unreported = undefined;
    return pending;
  }

  get snapshot() {
    return this.#recording instanceof RecordedFailure ? this.#recording.snapshot : undefined;
  }

  // Error properties can reenter the Host. The Engine records them after sealing ingress.
  // Visit the tree bottom up so a deep chain of failed children cannot overflow the stack.
  record(): RecordedFailure | AggregateError {
    if (this.#recording) return this.#recording;
    const pending: ReleaseFailure[] = [this];
    for (const failure of pending) {
      if (!Array.isArray(failure.#pending)) continue;
      for (const child of failure.#pending) if (!child.#recording) pending.push(child);
    }
    for (const failure of pending.reverse()) {
      const source = failure.#pending;
      failure.#pending = undefined;
      if (Array.isArray(source)) {
        const children = source.map((child) => child.#recording!);
        failure.#recording = new AggregateError(children, unresolvedMessage);
      } else {
        failure.#recording = new RecordedFailure(failure.reason);
        source?.();
      }
    }
    return this.#recording!;
  }
}
