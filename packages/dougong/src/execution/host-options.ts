import type { ScheduleDeadline } from '../primitives/deadline.js';
import type { HostLogRecord, HostOptions } from './host-api.js';
import { capturePlainRecord, recordFields } from '../primitives/data-capture.js';
import { assertTrimmedText } from '../primitives/text.js';
import { reportUnhandledError } from '../primitives/unhandled-error.js';
import { assertSynchronous, onPromiseSettlement } from '../primitives/async-result.js';

const defaultHostName = 'host';

const hostOptionFields = recordFields<HostOptions>()(
  'name',
  'log',
  'onError',
  'shutdownDeadline',
  'restorationDeadline',
);
export interface CapturedHostOptions {
  readonly name: string;
  readonly log: HostOptions['log'];
  readonly reportError: (error: unknown) => void;
  readonly shutdownDeadline: ScheduleDeadline | undefined;
  readonly restorationDeadline: ScheduleDeadline | undefined;
}

// Defaults apply only to omitted options; an explicit null is rejected like any other invalid value.
export function captureHostOptions(options: HostOptions): CapturedHostOptions {
  const input = capturePlainRecord(options, 'Host options', { fields: hostOptionFields });
  const name = input.name === undefined ? defaultHostName : input.name;
  assertTrimmedText(name, 'Host name');
  if (input.onError !== undefined && typeof input.onError !== 'function')
    throw new TypeError('Host onError must be a function');
  if (input.log !== undefined && typeof input.log !== 'function')
    throw new TypeError('Host log must be a function');
  if (input.shutdownDeadline !== undefined && typeof input.shutdownDeadline !== 'function')
    throw new TypeError('Host shutdownDeadline must be a function');
  if (input.restorationDeadline !== undefined && typeof input.restorationDeadline !== 'function')
    throw new TypeError('Host restorationDeadline must be a function');
  const write = input.log;
  const log =
    write
    && ((record: HostLogRecord) =>
      assertSynchronous(write(record), 'Logger methods must be synchronous'));
  return Object.freeze({
    name,
    log,
    reportError: createReporter(input.onError, log),
    shutdownDeadline: input.shutdownDeadline,
    restorationDeadline: input.restorationDeadline,
  });
}

function createReporter(
  onError: HostOptions['onError'],
  log: HostOptions['log'],
): (error: unknown) => void {
  const reportToLogger = (message: unknown) => {
    if (!log) return reportUnhandledError(message);
    try {
      log({ level: 'error', message, details: [] });
    } catch (failure) {
      reportUnhandledError(new AggregateError([message, failure], 'Host error logging failed'));
    }
  };
  if (!onError) return reportToLogger;
  return (error) => {
    const reportFailure = (failure: unknown) =>
      reportToLogger(new AggregateError([error, failure], 'Host error reporter failed'));
    try {
      onPromiseSettlement(Promise.resolve(onError(error)), undefined, reportFailure);
    } catch (failure) {
      reportFailure(failure);
    }
  };
}
