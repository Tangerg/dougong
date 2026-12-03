export interface ValidationIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<string | number>;
}

// Only arrays produced here can be shared by the command failure and its diagnostic snapshot.
const capturedIssues = new WeakMap<ReadonlyArray<unknown>, ReadonlyArray<ValidationIssue>>();

export function captureValidationIssues(
  issues: ReadonlyArray<unknown>,
): ReadonlyArray<ValidationIssue> {
  const previous = capturedIssues.get(issues);
  if (previous) return previous;
  const captured = Object.freeze(
    Array.from(issues, (issue) => {
      const { message, path } = (issue ?? {}) as {
        readonly message?: unknown;
        readonly path?: unknown;
      };
      return Object.freeze({
        message: typeof message === "string" ? message : "",
        ...(Array.isArray(path)
          ? { path: Object.freeze(Array.from(path, recordPathSegment)) }
          : {}),
      });
    }),
  );
  capturedIssues.set(captured, captured);
  return captured;
}

function recordPathSegment(segment: unknown): string | number {
  const key =
    segment !== null && typeof segment === "object" ? (segment as { key?: unknown }).key : segment;
  // JSON diagnostics keep finite indices as numbers; other keys keep their text.
  if (typeof key === "number" && Number.isFinite(key)) return key;
  return ["string", "number", "symbol"].includes(typeof key) ? String(key) : "[omitted]";
}
