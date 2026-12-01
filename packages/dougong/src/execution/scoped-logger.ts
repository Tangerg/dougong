import { DougongError, lifetimeDisposedCode } from "../contracts/errors.js";
import type { HostLogRecord } from "./host-api.js";
import type { Logger } from "../contracts/logging.js";
import type { InstanceMetadata } from "../composition/plugin.js";
import type { Lifetime } from "../lifetime/lifetime.js";
import { assertSynchronous } from "../primitives/async-result.js";

// Plugins may pass logging functions around; the Instance alone revokes them when its Lifetime ends.
// Revocation runs as an ordinary cleanup, so cleanups registered later may still log.
export class ScopedLogger {
  readonly handle: Logger = Object.freeze<Logger>({
    debug: (message, ...details) => this.#write("debug", message, details),
    info: (message, ...details) => this.#write("info", message, details),
    warn: (message, ...details) => this.#write("warn", message, details),
    error: (message, ...details) => this.#write("error", message, details),
  });
  #binding:
    | { readonly log: (record: HostLogRecord) => unknown; readonly metadata: InstanceMetadata }
    | undefined;

  constructor(
    log: (record: HostLogRecord) => unknown,
    metadata: InstanceMetadata,
    owner: Lifetime,
  ) {
    this.#binding = { log, metadata };
    owner.defer(() => {
      this.#binding = undefined;
    });
  }

  #write(level: keyof Logger, message: unknown, details: ReadonlyArray<unknown>) {
    const binding = this.#binding;
    if (!binding) throw new DougongError(lifetimeDisposedCode, "Logger scope has ended");
    assertSynchronous(
      binding.log({ level, message, instance: binding.metadata, details }),
      "Logger methods must be synchronous",
    );
  }
}
