// The SDK's callback reports a separate value. Awaiting its native Promise observes the real operation.
export function decoratedReceipt<T>(completion: Promise<T>, notification: T): Promise<T> {
  const early = Promise.resolve(notification);
  // oxlint-disable-next-line unicorn/no-thenable -- Model a decorated SDK receipt.
  return Object.defineProperty(completion, "then", { value: early.then.bind(early) });
}
