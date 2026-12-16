export function freezeAbortReason(): Readonly<Error>;
export function freezeAbortReason<T extends Error>(reason: T): Readonly<T>;
export function freezeAbortReason(
  reason: Error = new DOMException("This operation was aborted", "AbortError"),
) {
  // An AbortSignal retains its reason for life. Lazy native stack frames can keep the issuing
  // Engine and application callbacks alive even after their resource owners have retired.
  Object.assign(reason, { stack: undefined });
  return Object.freeze(reason);
}
