import { DiagnosticData } from './diagnostic-data.js';

export interface ValidationIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<string | number>;
}

function readIssue(value: unknown, data: DiagnosticData): ValidationIssue | undefined {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
    return undefined;
  const { message, path } = value as {
    readonly message?: unknown;
    readonly path?: unknown;
  };
  if (typeof message !== 'string') return undefined;
  const text = data.text(message);
  if (path === undefined) return Object.freeze({ message: text });
  if (!Array.isArray(path)) return undefined;
  const keys: Array<string | number> = [];
  for (const segment of data.items(path)) {
    const key: unknown =
      segment !== null && (typeof segment === 'object' || typeof segment === 'function')
        ? segment.key
        : segment;
    if (typeof key === 'number' && Number.isFinite(key)) keys.push(key);
    else if (typeof key === 'string' || typeof key === 'number' || typeof key === 'symbol')
      keys.push(data.text(String(key)));
    else return undefined;
  }
  return Object.freeze({ message: text, path: Object.freeze(keys) });
}

export function captureValidationIssues(issues: unknown): ReadonlyArray<ValidationIssue> {
  if (!Array.isArray(issues)) throw new TypeError('Standard Schema issues must be an array');
  const data = new DiagnosticData();
  return Object.freeze(
    Array.from(data.items(issues), (value, index) => {
      const issue = readIssue(value, data);
      if (!issue)
        throw new TypeError(
          `Standard Schema issue at index ${index} must have a string message and an optional path of property keys or key objects`,
        );
      return issue;
    }),
  );
}

// An unrelated exception can expose an arbitrary issues field. Keep its valid evidence.
export function projectValidationIssues(issues: readonly unknown[], data: DiagnosticData) {
  const result: ValidationIssue[] = [];
  for (const value of data.items(issues)) {
    const issue = readIssue(value, data);
    if (issue) result.push(issue);
  }
  return Object.freeze(result);
}
