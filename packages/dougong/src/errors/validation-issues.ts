import { DiagnosticData } from "./diagnostic-data.js";

export interface ValidationIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<string | number>;
}

export function captureValidationIssues(
  issues: ReadonlyArray<unknown>,
  data = new DiagnosticData(),
): ReadonlyArray<ValidationIssue> {
  return Object.freeze(
    Array.from(data.items(issues), (issue) => {
      const { message, path } = (issue ?? {}) as {
        readonly message?: unknown;
        readonly path?: unknown;
      };
      return Object.freeze({
        message: typeof message === "string" ? data.text(message) : "",
        ...(Array.isArray(path)
          ? {
              path: Object.freeze(
                Array.from(data.items(path), (part) => recordPathSegment(part, data)),
              ),
            }
          : {}),
      });
    }),
  );
}

function recordPathSegment(segment: unknown, data: DiagnosticData): string | number {
  const key =
    segment !== null && typeof segment === "object" ? (segment as { key?: unknown }).key : segment;
  if (typeof key === "number" && Number.isFinite(key)) return key;
  return data.text(["string", "number", "symbol"].includes(typeof key) ? String(key) : "[omitted]");
}
