import { DougongError, lifetimeDisposedCode } from "../errors/dougong-error.js";
import type { HostLogRecord } from "./host-api.js";
import type { Logger } from "../observation/logger.js";
import type { InstanceMetadata } from "../composition/plugin.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { assertSynchronous } from "../primitives/async-result.js";

export function createScopedLogger(
  log: (record: HostLogRecord) => unknown,
  metadata: InstanceMetadata,
  owner: Lifetime,
): Logger {
  let binding: { readonly log: typeof log; readonly metadata: InstanceMetadata } | undefined = {
    log,
    metadata,
  };
  // Cleanups registered later may still log. Retained methods lose the sink at this cleanup.
  owner.defer(() => {
    binding = undefined;
  });
  const method =
    (level: keyof Logger): Logger[typeof level] =>
    (message, ...details) => {
      if (!binding) throw new DougongError(lifetimeDisposedCode, "Logger scope has ended");
      const { log: write, metadata: instance } = binding;
      assertSynchronous(
        write({ level, message, instance, details }),
        "Logger methods must be synchronous",
      );
    };
  return Object.freeze({
    debug: method("debug"),
    info: method("info"),
    warn: method("warn"),
    error: method("error"),
  });
}
