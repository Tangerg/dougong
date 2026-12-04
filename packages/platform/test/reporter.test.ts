import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { decoratedReceipt } from "../../../shared/test-support/decorated-receipt";
import { createHost, type HostOptions } from "dougong";
import { createPlatform, memoryLoader } from "../src";
import { emptyPlugin, select } from "./fixtures";

it("uses the Host log when no onError callback is configured", async () => {
  const observerFailure = new Error("Platform observer failed");
  const log = vi.fn<NonNullable<HostOptions["log"]>>();
  const host = createHost({ log });
  const platform = createPlatform({
    id: "default-reporter",
    host,
    apiVersion: "1.0.0",
    load: memoryLoader([["sample", emptyPlugin("sample")]]),
  });
  const subscription = platform.diagnostics.subscribe(() => {
    throw observerFailure;
  });
  try {
    await select(platform, "sample", "sample");
    expect(log).toHaveBeenCalledExactlyOnceWith({
      level: "error",
      message: observerFailure,
      details: [],
    });
  } finally {
    subscription[Symbol.dispose]();
    await platform[Symbol.asyncDispose]();
  }
});

// Vitest mock functions also observe Promise results, so the sinks themselves stay unmocked.
it.each(["Host", "Platform"] as const)(
  "reports a %s observer failure and any sink failure through the Host after commit",
  async (source) => {
    const reporting = Promise.withResolvers<void>();
    const logging = Promise.withResolvers<void>();
    const reportReceipt = decoratedReceipt(reporting.promise, undefined);
    const logReceipt = decoratedReceipt(logging.promise, undefined);
    const observerFailure = new Error(source + " observer failed");
    const reporterFailure = new Error("Core reporter failed");
    const sinkFailure = new Error("Core logger failed");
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
      id: "reporter",
      host,
      apiVersion: "1.0.0",
      load: memoryLoader([["sample", emptyPlugin("sample")]]),
    });
    const registration = await select(platform, "sample", "sample");
    await host.start();
    const observer = vi.fn<() => void>(() => {
      throw observerFailure;
    });
    const diagnostics = source === "Host" ? host.diagnostics : platform.diagnostics;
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

      expect(reportError).toHaveBeenCalledTimes(reports);
      expect(logError).toHaveBeenCalledTimes(reports);
      expect(host.stateRevision).toBe(revision);
      expect(registration.snapshot?.status).toBe("installed");
    } finally {
      subscription[Symbol.dispose]();
      await platform[Symbol.asyncDispose]();
      await host.stop();
    }
  },
);
