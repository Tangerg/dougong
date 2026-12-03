import { DougongError } from "dougong";
import { onAbort } from "dougong/advanced";

export interface ExampleResult {
  readonly title: string;
  readonly facts: ReadonlyArray<string>;
}

export function whenAborted(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    onAbort(signal, () => resolve());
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
