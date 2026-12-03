import { captureValidationIssues, type ValidationIssue } from "./validation-issues.js";
import { isError, projectDetails, type ErrorDetails } from "./dougong-error.js";

export type ErrorSnapshot = {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly stack?: string;
  readonly cause?: ErrorSnapshot;
  readonly errors?: ReadonlyArray<ErrorSnapshot>;
  readonly details?: ErrorDetails;
  readonly fields?: Readonly<Record<string, string | ReadonlyArray<string>>>;
  readonly issues?: ReadonlyArray<ValidationIssue>;
} & (
  | { readonly error: ErrorSnapshot; readonly suppressed: ErrorSnapshot }
  | { readonly error?: never; readonly suppressed?: never }
);

const circularReference: ErrorSnapshot = Object.freeze({
  name: "CircularReference",
  message: "The error refers back to an error already recorded",
});

const unreadableError: ErrorSnapshot = Object.freeze({
  name: "UnreadableError",
  message: "Error properties could not be read",
});

type ErrorProjection = Generator<unknown, ErrorSnapshot, ErrorSnapshot>;

// Terminal diagnostics must not retain application resources through Error causes or custom fields.
export class RecordedFailure extends Error {
  // Errors from independent copies can explicitly publish the same data-only field protocol.
  static readonly fields: unique symbol = Symbol.for("dougong.RecordedFailure.fields");

  override readonly name = "RecordedFailure";
  readonly code: string | undefined;
  readonly #snapshot: ErrorSnapshot;

  get snapshot() {
    return this.#snapshot;
  }

  static capture(error: unknown): ErrorSnapshot {
    const snapshots = new Map<Error, ErrorSnapshot | null>();
    const stack: Array<{ source: Error; projection: ErrorProjection }> = [];
    const open = (value: unknown): ErrorSnapshot | undefined => {
      try {
        if (value !== null && typeof value === "object" && #snapshot in value)
          return value.#snapshot;
        if (!isError(value)) return nonErrorSnapshot(value);
        const previous = snapshots.get(value);
        if (previous !== undefined) return previous ?? circularReference;
        snapshots.set(value, null);
        stack.push({
          source: value,
          projection: projectError(value as Error & Readonly<Record<string, unknown>>),
        });
        return undefined;
      } catch {
        // A foreign object can even reject the native Error brand check.
        return unreadableError;
      }
    };
    let result = open(error);
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      let next: IteratorResult<unknown, ErrorSnapshot>;
      try {
        next = result ? frame.projection.next(result) : frame.projection.next();
      } catch {
        // Diagnostics cannot replace the failure that a command must deliver.
        next = { done: true, value: unreadableError };
      }
      if (next.done) {
        result = next.value;
        snapshots.set(frame.source, result);
        stack.pop();
      } else {
        result = open(next.value);
      }
    }
    return result!;
  }

  constructor(error: unknown) {
    const snapshot = RecordedFailure.capture(error);
    super(snapshot.message);
    this.code = snapshot.code;
    this.#snapshot = snapshot;
    // Replace even a missing stack so V8 constructor frames cannot retain the recorded application.
    this.stack = snapshot.stack ?? `${this.name}: ${snapshot.message}`;
    Object.freeze(this);
  }
}

// Yield each nested value so that unbounded cause and suppression chains use the explicit stack.
function* projectError(source: Error & Readonly<Record<string, unknown>>): ErrorProjection {
  const { name, message, stack, code, cause, errors, details, issues } = source;
  const fields = projectFields(source);
  const recordedCause = cause === undefined ? undefined : yield cause;
  let recordedErrors: ErrorSnapshot[] | undefined;
  if (Array.isArray(errors)) {
    recordedErrors = [];
    for (const error of errors) recordedErrors.push(yield error);
  }
  const snapshot = {
    name: typeof name === "string" ? name : "Error",
    message: typeof message === "string" ? message : "",
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof stack === "string" ? { stack } : {}),
    ...(recordedCause ? { cause: recordedCause } : {}),
    ...(recordedErrors ? { errors: Object.freeze(recordedErrors) } : {}),
    ...(fields ? { fields } : {}),
    ...(Array.isArray(issues) ? { issues: captureValidationIssues(issues) } : {}),
    ...(details !== null && typeof details === "object"
      ? { details: projectDetails(details) }
      : {}),
  };
  // Native and downlevel suppression store both failures as own data, even under a renamed Error.
  return Object.freeze(
    Object.hasOwn(source, "error") && Object.hasOwn(source, "suppressed")
      ? { ...snapshot, error: yield source.error, suppressed: yield source.suppressed }
      : snapshot,
  );
}

function projectFields(source: Error) {
  const fields: unknown = Object.getOwnPropertyDescriptor(source, RecordedFailure.fields)?.value;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return undefined;
  const entries: Array<[string, string | ReadonlyArray<string>]> = [];
  for (const [key, raw] of Object.entries(fields)) {
    if (typeof raw === "string") entries.push([key, raw]);
    else if (Array.isArray(raw))
      entries.push([
        key,
        Object.freeze(Array.from(raw).filter((item) => typeof item === "string")),
      ]);
  }
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : undefined;
}

function nonErrorSnapshot(value: unknown): ErrorSnapshot {
  const primitive = value === null || (typeof value !== "object" && typeof value !== "function");
  return Object.freeze({
    name: "NonError",
    message: primitive ? String(value) : "Non-Error object omitted",
  });
}
