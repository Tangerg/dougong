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
  const binding = owner.bind({ log, metadata });
  const method =
    (level: keyof Logger): Logger[typeof level] =>
    (message, ...details) => {
      const { log: write, metadata: instance } = binding();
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
