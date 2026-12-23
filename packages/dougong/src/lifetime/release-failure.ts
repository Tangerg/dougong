import type { ErrorSnapshot } from '../errors/recorded-failure.js';

// A rejected value can be undefined, so every failed release keeps it in a record of its own.
export interface ReleaseFailure {
  readonly reason: unknown;
  error?: ErrorSnapshot;
}

export type ReleaseOutcome = ReleaseFailure | void;

export function throwReleaseFailure(outcome: ReleaseOutcome) {
  if (outcome) throw outcome.reason;
}
