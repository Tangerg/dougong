import { captureUnhandledErrors } from '../../../shared/test-support/unhandled-errors';
import { setImmediate } from 'node:timers/promises';
import { createHost, type CancellationSignal, type HostOptions } from 'dougong';
import { SnapshotPublisher } from 'dougong/advanced';
import { expect, it, vi } from 'vitest';
import { decoratedReceipt } from '../../../shared/test-support/decorated-receipt';
import { createPlatform, memoryLoader } from '../src/index';
import {
  add,
  emptyPlugin,
  fixture,
  hostWithSubscription,
  select,
  VALUE,
  valuePlugin,
} from './fixtures';

it('rejects an invalid Host subscription without leaving a live observer', async () => {
  await using host = createHost();
  const read = vi.fn<() => number>(() => host.stateRevision);
  let notify!: () => void;
  expect(() =>
    createPlatform({
      id: 'invalid',
      apiVersion: '1.0.0',
      load: memoryLoader([]),
      host: {
        ...hostWithSubscription(host, (listener) => {
          notify = listener;
          return {} as Disposable;
        }),
        get stateRevision() {
          return read();
        },
      },
    }),
  ).toThrow('Host diagnostics subscription must return a Disposable');
  read.mockClear();
  notify();
  expect(read).not.toHaveBeenCalled();
});

it('withdraws the original Host subscription even when an adapter replaces its disposer', async () => {
  await using host = createHost();
  const notified = vi.fn<() => void>();
  const replaced = vi.fn<() => void>();
  let handle!: Disposable;
  const platform = createPlatform({
    id: 'observer',
    apiVersion: '1.0.0',
    load: memoryLoader([]),
    host: hostWithSubscription(host, (listener) => {
      const subscription = host.diagnostics.subscribe(() => {
        notified();
        listener();
      });
      handle = { [Symbol.dispose]: () => subscription[Symbol.dispose]() };
      return handle;
    }),
  });
  handle[Symbol.dispose] = replaced;
  await platform[Symbol.asyncDispose]();
  await host.start();
  expect(notified).not.toHaveBeenCalled();
  expect(replaced).not.toHaveBeenCalled();
});

it('keeps the failed disposal receipt after an asynchronous Host withdrawal', async () => {
  await using host = createHost();
  const withdrawal = vi.fn<() => Promise<void>>(async () => {});
  const platform = createPlatform({
    id: 'withdrawal',
    apiVersion: '1.0.0',
    load: memoryLoader([]),
    host: hostWithSubscription(host, () => ({ [Symbol.dispose]: withdrawal })),
  });
  const closing = platform[Symbol.asyncDispose]();
  await expect(closing).rejects.toThrow('Symbol.dispose must be synchronous');
  expect(platform[Symbol.asyncDispose]()).toBe(closing);
  expect(platform.diagnostics.get().status).toBe('disposed');
  expect(withdrawal).toHaveBeenCalledOnce();
});

it('uses the Host log when no onError callback is configured', async () => {
  const observerFailure = new Error('Platform observer failed');
  const log = vi.fn<NonNullable<HostOptions['log']>>();
  const host = createHost({ log });
  const platform = createPlatform({
    id: 'default-reporter',
    host,
    apiVersion: '1.0.0',
    load: memoryLoader([['sample', emptyPlugin('sample')]]),
  });
  const subscription = platform.diagnostics.subscribe(() => {
    throw observerFailure;
  });
  try {
    await select(platform, 'sample', 'sample');
    expect(log).toHaveBeenCalledExactlyOnceWith({
      level: 'error',
      message: observerFailure,
      details: [],
    });
  } finally {
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
  }
});

it('notifies Platform observers for execution changes, not for Service borrows', async () => {
  const { host, platform } = fixture([['provider', valuePlugin('provider', 1)]]);
  await using _platform = platform;
  const registration = await select(platform, 'provider', 'provider');
  await host.start();
  await platform.activate([registration]);
  const changed = vi.fn<() => void>();
  using _subscription = platform.diagnostics.subscribe(changed);
  expect(await host.use(VALUE, ({ value }) => value)).toBe(1);
  expect(changed).not.toHaveBeenCalled();
  await host.stop();
  expect(changed).toHaveBeenCalled();
  expect(platform.diagnostics.get().registrations.provider?.execution).toBe('stopped');
});

it('keeps an unmatched event silent while publishing explicit removals and new selections', async () => {
  const { platform } = fixture();
  await using _platform = platform;
  const sample = await select(platform, 'sample', 'one');
  const before = platform.diagnostics.get();
  const observed: (string | undefined)[] = [];
  using _subscription = platform.diagnostics.subscribe(() => {
    observed.push(platform.diagnostics.get().registrations.sample?.status);
  });

  await platform.activate('unmatched');
  expect(platform.diagnostics.get()).toBe(before);
  expect(observed).toEqual([]);

  await platform.activate('unmatched', { remove: [sample] });
  await select(platform, 'sample', 'two', { version: '2.0.0' });
  expect(observed).toEqual(['removing', undefined, 'selected']);
});

// Vitest mock functions also observe Promise results, so the sinks themselves stay unmocked.
it.each(['Host', 'Platform'] as const)(
  'reports a %s observer failure and any sink failure through the Host after commit',
  async (source) => {
    using unhandled = captureUnhandledErrors();
    const reporting = Promise.withResolvers<void>();
    const logging = Promise.withResolvers<void>();
    const reportReceipt = decoratedReceipt(reporting.promise, undefined);
    const logReceipt = decoratedReceipt(logging.promise, undefined);
    const observerFailure = new Error(source + ' observer failed');
    const reporterFailure = new Error('Core reporter failed');
    const sinkFailure = new Error('Core logger failed');
    const reportError = vi.fn<(error: unknown) => void>();
    const logError = vi.fn<(error: unknown) => void>();
    const host = createHost({
      onError(error) {
        reportError(error);
        return reportReceipt;
      },
      log: (({ message }: { message: unknown }) => {
        logError(message);
        return logReceipt;
      }) as never,
    });
    const platform = createPlatform({
      id: 'reporter',
      host,
      apiVersion: '1.0.0',
      load: memoryLoader([['sample', emptyPlugin('sample')]]),
    });
    const registration = await select(platform, 'sample', 'sample');
    await host.start();
    const observer = vi.fn<() => void>(() => {
      throw observerFailure;
    });
    const diagnostics = source === 'Host' ? host.diagnostics : platform.diagnostics;
    const subscription = diagnostics.subscribe(observer);
    try {
      const result = await platform.activate([registration]);
      subscription[Symbol.dispose]();
      const revision = host.stateRevision;
      const reports = observer.mock.calls.length;
      expect(reports).toBeGreaterThan(0);
      expect(result).toEqual({
        stateRevision: revision,
        affectedInstallations: [registration.installation!.id],
      });
      expect(reportError).toHaveBeenCalledTimes(reports);
      expect(reportError.mock.calls).toEqual(
        Array.from({ length: reports }, () => [observerFailure]),
      );
      expect(logError).not.toHaveBeenCalled();

      reporting.reject(reporterFailure);
      await setImmediate();

      expect(logError).toHaveBeenCalledTimes(reports);
      for (const [failure] of logError.mock.calls) {
        expect(failure).toBeInstanceOf(AggregateError);
        expect(failure).toMatchObject({ errors: [observerFailure, reporterFailure] });
      }

      logging.reject(sinkFailure);
      await setImmediate();
      expect(unhandled).toHaveBeenCalledTimes(reports);
      for (const [error] of unhandled.mock.calls) {
        expect(error).toMatchObject({
          errors: [
            { errors: [observerFailure, reporterFailure] },
            new TypeError('Logger methods must be synchronous'),
          ],
        });
      }

      expect(reportError).toHaveBeenCalledTimes(reports);
      expect(logError).toHaveBeenCalledTimes(reports);
      expect(host.stateRevision).toBe(revision);
      expect(registration.snapshot?.status).toBe('installed');
    } finally {
      subscription[Symbol.dispose]();
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);

it.each(['select', 'activate', 'dispose'] as const)(
  "does not reject a committed Platform %s when another publisher's observer fails",
  async (operation) => {
    const observerFailure = new Error('external observer failed');
    const foreignReport = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => 1, foreignReport);
    using _externalSubscription = publisher.view.subscribe(() => {
      throw observerFailure;
    });
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ onError: report });
    const platform = createPlatform({
      id: 'notifications',
      host,
      apiVersion: '1.0.0',
      load: memoryLoader([['sample', emptyPlugin('sample')]]),
    });
    const artifact = add(platform, 'sample', 'sample');
    const registration =
      operation === 'select' ? undefined : (await platform.select([artifact]))[0];
    if (operation === 'dispose') await platform.activate([registration!]);
    let observed = false;
    const subscription = platform.diagnostics.subscribe(() => {
      const snapshot = platform.diagnostics.get();
      const status = snapshot.registrations.sample?.status;
      if (
        !observed
        && ((operation === 'select' && status === 'selected')
          || (operation === 'activate' && status === 'installed')
          || (operation === 'dispose' && snapshot.status === 'disposed'))
      ) {
        observed = true;
        publisher.invalidate();
      }
    });
    let outcome: string;
    try {
      await (operation === 'select'
        ? platform.select([artifact])
        : operation === 'activate'
          ? platform.activate([registration!])
          : platform[Symbol.asyncDispose]());
      outcome = 'fulfilled';
    } catch {
      outcome = 'rejected';
    }
    subscription[Symbol.dispose]();
    const committed =
      operation === 'select'
        ? platform.registrations()[0]?.selectedArtifact === artifact
        : operation === 'activate'
          ? registration!.snapshot?.status === 'installed'
            && host.installation(registration!.id) !== undefined
          : platform.status === 'disposed' && host.installation(registration!.id) === undefined;
    await platform[Symbol.asyncDispose]();
    await host.stop();
    expect(observed).toBe(true);
    expect(committed).toBe(true);
    expect(outcome).toBe('fulfilled');
    expect(foreignReport).toHaveBeenCalledWith(observerFailure);
    expect(report).not.toHaveBeenCalled();
  },
);

it.each(['after activation', 'during notification'] as const)(
  'finishes activation ownership when another observer fails and disposal starts %s',
  async (disposalTiming) => {
    const observerFailure = new Error('external observer failed');
    const foreignReport = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => 1, foreignReport);
    using _externalSubscription = publisher.view.subscribe(() => {
      throw observerFailure;
    });
    const report = vi.fn<(error: unknown) => void>();
    const platform = createPlatform({
      id: 'notifications',
      host: createHost({ onError: report }),
      apiVersion: '1.0.0',
      load: memoryLoader([['sample', emptyPlugin('sample')]]),
    });
    const registration = await select(platform, 'sample', 'sample');
    let observed = false;
    let disposing: Promise<void> | undefined;
    const subscription = platform.diagnostics.subscribe(() => {
      if (!observed && registration.snapshot?.status === 'activating') {
        observed = true;
        if (disposalTiming === 'during notification') disposing = platform[Symbol.asyncDispose]();
        publisher.invalidate();
      }
    });
    const outcome = await platform.activate([registration]).then(
      () => 'fulfilled',
      () => 'rejected',
    );
    subscription[Symbol.dispose]();
    const registrationStatus = registration.snapshot?.status;
    const disposal = await Promise.race([
      (disposing ?? platform[Symbol.asyncDispose]()).then(() => 'settled'),
      setImmediate().then(() => 'unfinished'),
    ]);
    expect(observed).toBe(true);
    expect({ disposal, status: platform.status }).toEqual({
      disposal: 'settled',
      status: 'disposed',
    });
    const activationSettled =
      outcome === 'fulfilled'
        ? registrationStatus === 'installed'
        : registrationStatus !== 'activating';
    expect(activationSettled).toBe(true);
    expect(foreignReport).toHaveBeenCalledWith(observerFailure);
    expect(report).not.toHaveBeenCalled();
  },
);

it('keeps notifications queued by cancelled loader callbacks from rejecting the new selection', async () => {
  const observerFailure = new Error('cancel observer failed');
  const foreignReport = vi.fn<(error: unknown) => void>();
  using publisher = new SnapshotPublisher(() => 1, foreignReport);
  using _subscription = publisher.view.subscribe(() => {
    throw observerFailure;
  });
  const report = vi.fn<(error: unknown) => void>();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<ReturnType<typeof emptyPlugin>>();
  const platform = createPlatform({
    id: 'cancel-notifications',
    host: createHost({ onError: report }),
    apiVersion: '1.0.0',
    load(_reference: string, signal: CancellationSignal) {
      signal.onAbort(() => publisher.invalidate());
      entered.resolve();
      return resume.promise;
    },
  });
  const registration = await select(platform, 'sample', 'initial');
  const activation = platform.activate([registration]).catch((error: unknown) => error);
  await entered.promise;
  try {
    const replacement = add(platform, 'sample', 'replacement', '2.0.0');
    expect(await platform.select([replacement])).toEqual([registration]);
    expect(registration.selectedArtifact).toBe(replacement);
    expect(await activation).toMatchObject({ code: 'SELECTION_SUPERSEDED' });
    expect(foreignReport).toHaveBeenCalledWith(observerFailure);
    expect(report).not.toHaveBeenCalled();
  } finally {
    resume.resolve(emptyPlugin('sample'));
    await activation;
    await platform[Symbol.asyncDispose]();
  }
});
