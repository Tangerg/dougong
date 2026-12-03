import { expect, it, vi } from "vitest";
import { createHost } from "dougong";
import { createPlatform, MemoryLoader } from "../src";
import { emptyPlugin, nextTurn, select } from "./fixtures";

// Promise-returning callbacks stay unmocked because Vitest also observes mock Promise results.
it("observes a Platform error reporter rejection without changing its commit", async () => {
  const pending = Promise.withResolvers<void>();
  const observerFailure = new Error("Platform observer failed");
  const sinkFailure = new Error("Platform error reporter failed");
  const logError = vi.fn<(error: unknown) => void>();
  const host = createHost();
  const platform = createPlatform({
    id: "reporter",
    host,
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map([["sample", { default: emptyPlugin("sample") }]])),
    onError(error) {
      logError(error);
      return pending.promise;
    },
  });
  const registration = await select(platform, "sample", "sample");
  await host.start();
  const observer = vi.fn<() => void>(() => {
    throw observerFailure;
  });
  const subscription = platform.diagnostics.subscribe(observer);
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
    expect(logError).toHaveBeenCalledTimes(reports);
    expect(logError.mock.calls).toEqual(Array.from({ length: reports }, () => [observerFailure]));

    pending.reject(sinkFailure);
    await nextTurn();

    expect(logError).toHaveBeenCalledTimes(reports);
    expect(host.stateRevision).toBe(revision);
    expect(registration.status).toBe("installed");
  } finally {
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});

it("reports observer failures to the console without an onError option", async () => {
  const observerFailure = new Error("Platform observer failed");
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const host = createHost();
  const platform = createPlatform({
    id: "default-reporter",
    host,
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map([["sample", { default: emptyPlugin("sample") }]])),
  });
  const subscription = platform.diagnostics.subscribe(() => {
    throw observerFailure;
  });
  try {
    await select(platform, "sample", "sample");
    expect(consoleError).toHaveBeenCalledWith(observerFailure);
  } finally {
    subscription[Symbol.dispose]();
    consoleError.mockRestore();
    await platform[Symbol.asyncDispose]();
  }
});

it("observes Core reporter and terminal logger rejections after a Platform commit", async () => {
  const reporting = Promise.withResolvers<void>();
  const logging = Promise.withResolvers<void>();
  const observerFailure = new Error("Core observer failed");
  const reporterFailure = new Error("Core reporter failed");
  const sinkFailure = new Error("Core logger failed");
  const reportError = vi.fn<(error: unknown) => void>();
  const logError = vi.fn<(error: unknown) => void>();
  const host = createHost({
    onError(error) {
      reportError(error);
      return reporting.promise;
    },
    log: (({ message }: { message: unknown }) => {
      logError(message);
      return logging.promise;
    }) as never,
  });
  const platform = createPlatform({
    id: "reporter",
    host,
    apiVersion: "1.0.0",
    loader: new MemoryLoader(new Map([["sample", { default: emptyPlugin("sample") }]])),
  });
  const registration = await select(platform, "sample", "sample");
  await host.start();
  const observer = vi.fn<() => void>(() => {
    throw observerFailure;
  });
  const subscription = host.diagnostics.subscribe(observer);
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
    await nextTurn();

    expect(logError).toHaveBeenCalledTimes(reports);
    for (const [failure] of logError.mock.calls) {
      expect(failure).toBeInstanceOf(AggregateError);
      expect(failure).toMatchObject({ errors: [observerFailure, reporterFailure] });
    }

    logging.reject(sinkFailure);
    await nextTurn();

    expect(reportError).toHaveBeenCalledTimes(reports);
    expect(logError).toHaveBeenCalledTimes(reports);
    expect(host.stateRevision).toBe(revision);
    expect(registration.status).toBe("installed");
  } finally {
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
    await host.stop();
  }
});
