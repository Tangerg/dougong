import { vi } from 'vitest';
import * as reporting from '../../packages/dougong/src/primitives/unhandled-error';

// Vitest treats unhandled rejections as suite failures. Capture only Dougong's terminal reports.
export function captureUnhandledErrors() {
  return vi.spyOn(reporting, 'reportUnhandledError').mockImplementation(() => {});
}
