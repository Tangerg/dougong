import { DiagnosticData } from "./diagnostic-data.js";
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
  readonly repeated?: true;
  readonly truncated?: true;
} & (
  | { readonly error: ErrorSnapshot; readonly suppressed: ErrorSnapshot }
  | { readonly error?: never; readonly suppressed?: never }
);

const omitted: ErrorSnapshot = Object.freeze({
  name: "OmittedError",
  message: "Diagnostic limit reached",
});
const unreadable: ErrorSnapshot = Object.freeze({
  name: "UnreadableError",
  message: "Error properties could not be read",
});

type Identity = Pick<ErrorSnapshot, "name" | "message" | "code">;
function identity(
  source: { name?: unknown; code?: unknown; message?: unknown },
  data: DiagnosticData,
): Identity {
  const { name, code, message } = source;
  return {
    name: data.text(typeof name === "string" ? name : "Error"),
    ...(typeof code === "string" ? { code: data.text(code) } : {}),
    message: data.text(typeof message === "string" ? message : ""),
  };
}

const recordings = new WeakMap<object, ErrorSnapshot>();

function snapshotOf(value: unknown) {
  return value !== null && typeof value === "object" ? recordings.get(value) : undefined;
}

class FailureCapture {
  readonly data = new DiagnosticData(256, 65_536);
  // A quarantine may continue receiving failures after the original exceptions are collectible.
  readonly #seen = new WeakMap<object, Identity>();

  read(value: unknown, detached = false): ErrorSnapshot {
    const data = this.data;
    if (!data.entry()) return omitted;
    try {
      const recorded = snapshotOf(value);
      if (recorded) {
        value = recorded;
        detached = true;
      }
      if (!detached && !isError(value)) {
        const primitive =
          value === null || (typeof value !== "object" && typeof value !== "function");
        return Object.freeze({
          name: "NonError",
          message: data.text(primitive ? String(value) : "Non-Error object omitted"),
        });
      }
      const source = value as Error & Readonly<Record<string, unknown>>;
      const previous = this.#seen.get(source);
      if (previous) return Object.freeze({ ...identity(previous, data), repeated: true });
      const header = identity(source, data);
      this.#seen.set(source, header);
      if (detached && source.truncated === true) data.truncated = true;
      if (detached && source.repeated === true) return Object.freeze({ ...header, repeated: true });

      const { cause, errors, details, issues } = source;
      const child = (item: unknown) => this.read(item, detached);
      const snapshot = {
        ...header,
        ...(cause === undefined ? {} : { cause: child(cause) }),
        ...(Array.isArray(errors)
          ? { errors: Object.freeze(Array.from(data.items(errors), child)) }
          : {}),
        ...(Object.hasOwn(source, "error") && Object.hasOwn(source, "suppressed")
          ? { error: child(source.error), suppressed: child(source.suppressed) }
          : {}),
        ...(details !== null && typeof details === "object"
          ? { details: projectDetails(details, data) }
          : {}),
        ...(Array.isArray(issues) ? { issues: captureValidationIssues(issues, data) } : {}),
      };
      const fields = projectFields(
        detached
          ? source.fields
          : Object.getOwnPropertyDescriptor(source, RecordedFailure.fields)?.value,
        data,
      );
      const stack = source.stack;
      return Object.freeze({
        ...snapshot,
        ...(fields ? { fields } : {}),
        ...(typeof stack === "string" ? { stack: data.text(stack) } : {}),
      });
    } catch {
      // Diagnostics cannot replace the rejection, even when a foreign Error has unreadable properties.
      return unreadable;
    }
  }
}

export class RecordedFailure extends Error {
  static readonly fields: unique symbol = Symbol.for("dougong.RecordedFailure.fields");
  override readonly name = "RecordedFailure";
  readonly code: string | undefined;

  get snapshot(): ErrorSnapshot {
    const snapshot = recordings.get(this);
    if (!snapshot) throw new TypeError("Invalid RecordedFailure receiver");
    return snapshot;
  }

  static capture(error: unknown): ErrorSnapshot {
    const previous = snapshotOf(error);
    if (previous) return previous;
    const capture = new FailureCapture();
    const snapshot = capture.read(error);
    return capture.data.truncated ? Object.freeze({ ...snapshot, truncated: true }) : snapshot;
  }

  constructor(error: unknown) {
    const snapshot = RecordedFailure.capture(error);
    super(snapshot.message);
    this.code = snapshot.code;
    recordings.set(this, snapshot);
    // Replace even a missing stack so V8 constructor frames cannot retain the recorded application.
    this.stack = snapshot.stack ?? `${this.name}: ${snapshot.message}`;
    Object.freeze(this);
  }
}

// Late failures extend the same bounded aggregate. Published snapshots keep their original children.
export class FailureGroup {
  readonly #capture = new FailureCapture();
  #snapshot: ErrorSnapshot & { readonly errors: ReadonlyArray<ErrorSnapshot> };

  constructor(message: string) {
    const { data } = this.#capture;
    data.entry();
    this.#snapshot = Object.freeze({
      ...identity({ name: "AggregateError", message }, data),
      errors: Object.freeze([]),
    });
  }

  get snapshot(): ErrorSnapshot {
    return this.#snapshot;
  }

  append(errors: ReadonlyArray<unknown>) {
    const additions = Array.from(this.#capture.data.items(errors), (error) =>
      this.#capture.read(error),
    );
    if (!additions.length && Boolean(this.#snapshot.truncated) === this.#capture.data.truncated)
      return;
    this.#snapshot = Object.freeze({
      ...this.#snapshot,
      errors: Object.freeze([...this.#snapshot.errors, ...additions]),
      ...(this.#capture.data.truncated && { truncated: true as const }),
    });
  }
}

function projectFields(fields: unknown, data: DiagnosticData) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return undefined;
  const entries: Array<[string, string | ReadonlyArray<string>]> = [];
  for (const key in fields) {
    if (!data.entry()) break;
    if (!Object.hasOwn(fields, key)) continue;
    const capturedKey = data.text(key);
    if (capturedKey.length !== key.length) break;
    const raw: unknown = (fields as Readonly<Record<string, unknown>>)[key];
    if (typeof raw === "string") entries.push([capturedKey, data.text(raw)]);
    else if (Array.isArray(raw)) {
      const strings: string[] = [];
      for (const item of data.items(raw)) {
        if (typeof item === "string") strings.push(data.text(item));
      }
      entries.push([capturedKey, Object.freeze(strings)]);
    }
  }
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : undefined;
}
