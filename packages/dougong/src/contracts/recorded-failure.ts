import { isError, projectDetails, type ErrorDetails } from "./errors.js";

export type ErrorSnapshot = {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly stack?: string;
  readonly cause?: ErrorSnapshot;
  readonly errors?: ReadonlyArray<ErrorSnapshot>;
  readonly details?: ErrorDetails;
  readonly fields?: Readonly<Record<string, string | ReadonlyArray<string>>>;
  readonly issues?: ReadonlyArray<{
    readonly message: string;
    readonly path?: ReadonlyArray<string | number>;
  }>;
} & (
  | { readonly error: ErrorSnapshot; readonly suppressed: ErrorSnapshot }
  | { readonly error?: never; readonly suppressed?: never }
);

const circularReference: ErrorSnapshot = Object.freeze({
  name: "CircularReference",
  message: "The error refers back to an error already recorded",
});

// Terminal diagnostics must not retain application resources through Error causes or custom fields.
export class RecordedFailure extends Error {
  override readonly name = "RecordedFailure";
  readonly code: string | undefined;
  readonly #snapshot: ErrorSnapshot;

  get snapshot() {
    return this.#snapshot;
  }

  static #recorded(value: unknown) {
    return value !== null && typeof value === "object" && #snapshot in value
      ? value.#snapshot
      : undefined;
  }

  // Fields name a domain error's own data, such as a denied permission list, to keep as text.
  static capture(error: unknown, fields: ReadonlyArray<string> = []): ErrorSnapshot {
    return new FailureRecorder(RecordedFailure.#recorded, fields).record(error);
  }

  constructor(error: unknown, fields: ReadonlyArray<string> = []) {
    const snapshot = RecordedFailure.capture(error, fields);
    super(snapshot.message);
    this.code = snapshot.code;
    this.#snapshot = snapshot;
    // Replace even a missing stack so V8 constructor frames cannot retain the recorded application.
    this.stack = snapshot.stack ?? `${this.name}: ${snapshot.message}`;
    Object.freeze(this);
  }
}

class FailureRecorder {
  readonly #recorded: (value: unknown) => ErrorSnapshot | undefined;
  readonly #fields: ReadonlyArray<string>;
  // null marks an ancestor whose snapshot has not finished. Later references share its data.
  readonly #snapshots = new Map<Error, ErrorSnapshot | null>();

  constructor(
    recorded: (value: unknown) => ErrorSnapshot | undefined,
    fields: ReadonlyArray<string>,
  ) {
    this.#recorded = recorded;
    this.#fields = fields;
  }

  record(value: unknown): ErrorSnapshot {
    const recorded = this.#recorded(value);
    if (recorded) return recorded;
    if (!isError(value)) return nonErrorSnapshot(value);
    const previous = this.#snapshots.get(value);
    if (previous === null) return circularReference;
    if (previous) return previous;

    this.#snapshots.set(value, null);
    const snapshot = this.#project(value as Error & Readonly<Record<string, unknown>>);
    this.#snapshots.set(value, snapshot);
    return snapshot;
  }

  #project(source: Error & Readonly<Record<string, unknown>>): ErrorSnapshot {
    const { name, message, stack, code, cause, errors, details, issues } = source;
    const fields = this.#selectFields(source);
    const snapshot = {
      name: typeof name === "string" ? name : "Error",
      message: typeof message === "string" ? message : "",
      ...(typeof code === "string" ? { code } : {}),
      ...(typeof stack === "string" ? { stack } : {}),
      ...(cause === undefined ? {} : { cause: this.record(cause) }),
      ...(Array.isArray(errors)
        ? { errors: Object.freeze(errors.map((error) => this.record(error))) }
        : {}),
      ...(fields ? { fields } : {}),
      ...(Array.isArray(issues) ? { issues: recordIssues(issues) } : {}),
      ...(details !== null && typeof details === "object"
        ? { details: projectDetails(details) }
        : {}),
    };
    // Native and downlevel suppression store both failures as own data, even under a renamed Error.
    return Object.freeze(
      Object.hasOwn(source, "error") && Object.hasOwn(source, "suppressed")
        ? {
            ...snapshot,
            error: this.record(source.error),
            suppressed: this.record(source.suppressed),
          }
        : snapshot,
    );
  }

  #selectFields(source: Readonly<Record<string, unknown>>) {
    const entries = this.#fields.flatMap((key): Array<[string, string | ReadonlyArray<string>]> => {
      const raw = Object.hasOwn(source, key) ? source[key] : undefined;
      if (typeof raw === "string") return [[key, raw]];
      if (Array.isArray(raw))
        return [[key, Object.freeze(raw.filter((item) => typeof item === "string"))]];
      return [];
    });
    return entries.length ? Object.freeze(Object.fromEntries(entries)) : undefined;
  }
}

function nonErrorSnapshot(value: unknown): ErrorSnapshot {
  const primitive = value === null || (typeof value !== "object" && typeof value !== "function");
  return Object.freeze({
    name: "NonError",
    message: primitive ? String(value) : "Non-Error object omitted",
  });
}

function recordIssues(issues: ReadonlyArray<unknown>) {
  return Object.freeze(
    issues.map((issue) => {
      const { message, path } = (issue ?? {}) as {
        readonly message?: unknown;
        readonly path?: unknown;
      };
      return Object.freeze({
        message: typeof message === "string" ? message : "",
        ...(Array.isArray(path) ? { path: Object.freeze(path.map(recordPathSegment)) } : {}),
      });
    }),
  );
}

function recordPathSegment(segment: unknown): string | number {
  const key =
    segment !== null && typeof segment === "object" ? (segment as { key?: unknown }).key : segment;
  // JSON diagnostics keep finite indices as numbers; other keys keep their text.
  if (typeof key === "number" && Number.isFinite(key)) return key;
  return ["string", "number", "symbol"].includes(typeof key) ? String(key) : "[omitted]";
}
