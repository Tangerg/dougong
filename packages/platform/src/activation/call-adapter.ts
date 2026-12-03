import { onAbort, waitForResult } from "dougong/advanced";

// Each adapter receives a fresh signal whose cancellation hides the private operation reason.
export async function callAdapter<T>(run: (signal: AbortSignal) => T, parent: AbortSignal) {
  const controller = new AbortController();
  const detach = onAbort(parent, () => controller.abort());
  try {
    return await waitForResult(parent, () => run(controller.signal));
  } finally {
    detach();
  }
}
