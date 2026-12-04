import type { HostLogRecord, HostOptions } from "./host-api.js";
import { capturePlainRecord, recordFields } from "../primitives/record.js";
import { assertTrimmedText } from "../primitives/text.js";
import { captureTimerDelay } from "../primitives/timer.js";
import { onPromiseSettlement } from "../primitives/async-result.js";

const defaultHostName = "host";

const hostOptionFields = recordFields<HostOptions>()(
  "name",
  "log",
  "onError",
  "shutdownTimeoutMilliseconds",
  "restorationTimeoutMilliseconds",
);
export interface CapturedHostOptions {
  readonly name: string;
  readonly log: (record: HostLogRecord) => unknown;
  readonly reportError: (error: unknown) => void;
  readonly shutdownTimeoutMilliseconds: number | undefined;
  readonly restorationTimeoutMilliseconds: number | undefined;
}

// Defaults apply only to omitted options; an explicit null is rejected like any other invalid value.
export function captureHostOptions(options: HostOptions): CapturedHostOptions {
  const input = capturePlainRecord(options, "Host options", { fields: hostOptionFields });
  const name = input.name === undefined ? defaultHostName : input.name;
  assertTrimmedText(name, "Host name");
  if (input.onError !== undefined && typeof input.onError !== "function")
    throw new TypeError("Host onError must be a function");
  if (input.log !== undefined && typeof input.log !== "function")
    throw new TypeError("Host log must be a function");
  const log = input.log ?? consoleLog;
  const shutdownTimeoutMilliseconds = captureTimerDelay(
    input.shutdownTimeoutMilliseconds,
    "shutdownTimeoutMilliseconds",
  );
  const restorationTimeoutMilliseconds = captureTimerDelay(
    input.restorationTimeoutMilliseconds,
    "restorationTimeoutMilliseconds",
  );
  return Object.freeze({
    name,
    log,
    reportError: createReporter(input.onError, log),
    shutdownTimeoutMilliseconds,
    restorationTimeoutMilliseconds,
  });
}

function consoleLog({ level, message, instance, details }: HostLogRecord): void {
  if (instance) console[level](message, instance, ...details);
  else console[level](message, ...details);
}

function createReporter(
  onError: HostOptions["onError"],
  log: (record: HostLogRecord) => unknown,
): (error: unknown) => void {
  const reportToLogger = (message: unknown) => {
    try {
      onPromiseSettlement(
        Promise.resolve(log({ level: "error", message, details: [] })),
        undefined,
        () => undefined,
      );
    } catch {
      // The terminal sink cannot change the outcome being reported.
    }
  };
  if (!onError) return reportToLogger;
  return (error) => {
    const reportFailure = (failure: unknown) =>
      reportToLogger(new AggregateError([error, failure], "Host error reporter failed"));
    try {
      onPromiseSettlement(Promise.resolve(onError(error)), undefined, reportFailure);
    } catch (failure) {
      reportFailure(failure);
    }
  };
}
