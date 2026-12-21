import { createCancellation } from 'dougong';

export function cancelledSignal(reason?: unknown) {
  const cancellation = createCancellation();
  cancellation.abort(reason);
  return cancellation.signal;
}
