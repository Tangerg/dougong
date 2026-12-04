export function errorTree(error: unknown): unknown[] {
  return [
    error,
    ...(error instanceof AggregateError ? error.errors.flatMap(errorTree) : []),
    ...(error instanceof Error && error.cause !== undefined ? errorTree(error.cause) : []),
  ];
}
