import { asyncDisposeSymbol, type CancellationSignal, type LifetimeContext } from "dougong";
import { waitForResult } from "dougong/advanced";

export type AcquisitionResult<T> =
  | { readonly status: "acquired"; readonly value: T }
  | { readonly status: "failed"; readonly error: unknown }
  | { readonly status: "retired" };

async function handoff<T>(
  generation: LifetimeContext,
  operations: LifetimeContext,
  signal: CancellationSignal,
  start: () => PromiseLike<T>,
  dispose: (value: Awaited<T>) => unknown,
): Promise<AcquisitionResult<Awaited<T>>> {
  const retired = () => signal.aborted || generation.signal.aborted;
  if (retired()) return { status: "retired" };
  if (typeof dispose !== "function") throw new TypeError("Resource disposal must be a function");

  // Reserve before starting: shutdown may seal both owners before a non-cooperative factory returns.
  let reclaim: (() => unknown) | undefined;
  const reservation = operations.defer(() => reclaim?.());
  let result: AcquisitionResult<Awaited<T>> = { status: "retired" };
  try {
    if (!retired()) {
      const value = await start();
      // Reading callback properties after acquisition could fail before reclamation is armed.
      reclaim = () => dispose(value);
      if (!retired()) {
        generation.defer(reclaim);
        reclaim = undefined;
        result = { status: "acquired", value };
      }
    }
  } catch (error) {
    try {
      await reservation[asyncDisposeSymbol]();
    } catch (releaseError) {
      throw new AggregateError([error, releaseError], "Resource ownership transfer failed");
    }
    throw error;
  }
  await reservation[asyncDisposeSymbol]();
  return result;
}

export function acquireForLifetime<T>(
  generation: LifetimeContext,
  operations: LifetimeContext,
  start: () => PromiseLike<T>,
  dispose: (value: Awaited<T>) => unknown,
): Promise<AcquisitionResult<Awaited<T>>> {
  const signal = generation.signal;
  // A generation retired before the next microtask must never submit a Task to operations.
  return Promise.resolve().then(() =>
    waitForResult(signal, () => {
      const operation = operations.spawn((signal) =>
        handoff(generation, operations, signal, start, dispose),
      );
      // The Task reports its failure. The waiting generation receives it as data.
      return operation.result.catch((error: unknown) => ({ status: "failed", error }) as const);
    }),
  );
}
