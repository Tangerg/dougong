import { DougongError, type CancellationSignal } from "dougong";

export interface ExampleResult {
  readonly title: string;
  readonly facts: ReadonlyArray<string>;
}

export function whenAborted(signal: CancellationSignal) {
  return new Promise<void>((resolve) => {
    signal.onAbort(() => resolve());
  });
}

export async function expectFailure(code: string, operation: () => unknown): Promise<DougongError> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof DougongError && error.code === code) return error;
    throw error;
  }
  throw new Error(`Expected the example operation to fail with ${code}`);
}
