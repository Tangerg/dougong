// ES exposes independent failures through the runtime's unhandled rejection reporting.
export function reportUnhandledError(error: unknown): void {
  void Promise.reject(error);
}
