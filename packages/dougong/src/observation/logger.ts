import type { SynchronousResult } from "../primitives/async-result.js";

export interface Logger {
  readonly debug: (message: unknown, ...details: unknown[]) => SynchronousResult<void>;
  readonly info: (message: unknown, ...details: unknown[]) => SynchronousResult<void>;
  readonly warn: (message: unknown, ...details: unknown[]) => SynchronousResult<void>;
  readonly error: (message: unknown, ...details: unknown[]) => SynchronousResult<void>;
}
