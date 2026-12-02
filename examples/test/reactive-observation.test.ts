import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../tooling/testing/garbage";
import { ControlledReadable } from "../../tooling/testing/controlled-readable";
import {
  createResourceAuthority,
  createHost,
  definePlugin,
  DougongError,
  type HostLogRecord,
} from "dougong";
import {
  observe,
  bridge,
  signal,
  type Readable,
  type AsyncDisposable,
  type Disposable,
} from "@dougongjs/reactive";

const resourceAuthority = createResourceAuthority();

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function disposable(dispose: () => void): Disposable {
  return { [Symbol.dispose]: dispose };
}

function observeHostErrors() {
  const error = vi.fn<(failure: unknown) => void>();
  return {
    error,
    log: (record: HostLogRecord) => {
      if (record.level === "error") error(record.message);
    },
  };
}

function errorTree(error: unknown): unknown[] {
  return error instanceof AggregateError
    ? [error, ...error.errors.flatMap((nested) => errorTree(nested))]
    : error instanceof Error && error.cause !== undefined
      ? [error, ...errorTree(error.cause)]
      : [error];
}

function isQuarantineFailure(error: unknown): error is DougongError<"HOST_QUARANTINED"> {
  return error instanceof DougongError && error.code === "HOST_QUARANTINED";
}

describe("observe composition", () => {
  it("does not establish a replacement after cancellation during the previous cleanup", async () => {
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const report = vi.fn<(error: unknown) => void>();
    const host = createHost({ resourceAuthority, onError: report });
    const change = host.change();
    const source = signal(1);
    const seen: number[] = [];
    change.install(
      definePlugin({
        name: "observe.cancelled-replacement",
        setup(context) {
          observe(context.lifetime, source, (value, child) => {
            seen.push(value);
            child.defer(async () => {
              entered.resolve();
              await resume.promise;
            });
          });
        },
      }),
      { id: "observe.cancelled-replacement" },
    );
    await host.apply(await host.plan(change));
    await host.start();
    source.set(2);
    await entered.promise;
    const stopped = host.stop();
    await tick();
    resume.resolve();
    await stopped;
    expect(seen).toEqual([1]);
    expect(report).not.toHaveBeenCalled();
  });

  it("reads the initial value after ownership and subscription have been established", async () => {
    const host = createHost({ resourceAuthority });
    const change = host.change();
    const source = signal(0);
    const seen: number[] = [];
    let begin!: () => AsyncDisposable;
    const installation = change.install(
      definePlugin({
        name: "observe.initial-boundary",
        setup(context) {
          begin = () => observe(context.lifetime, source, (value) => seen.push(value));
        },
      }),
      { id: "observe.initial-boundary" },
    );
    await host.apply(await host.plan(change));
    await host.start();
    const subscription = host.diagnostics.subscribe(() => {
      const lifetime = host.diagnostics
        .get()
        .installations.find((item) => item.id === installation.id)?.lifetime;
      if (lifetime?.children.length) source.set(1);
    });
    try {
      const observation = begin();
      await tick();
      expect(seen).toEqual([1]);
      await observation[Symbol.asyncDispose]();
    } finally {
      subscription[Symbol.dispose]();
      await host.stop();
    }
  });

  it("rejects callable thenables and releases the initial subscription", async () => {
    const source = new ControlledReadable(1);
    const thenable = new Proxy(() => undefined, {
      has(target, property) {
        return property === "then" || Reflect.has(target, property);
      },
      get(target, property, receiver) {
        if (property === "then") {
          return (_resolve: (value: void) => void, reject: (error: unknown) => void) => {
            reject(new Error("thenable rejected"));
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const plugin = definePlugin({
      name: "observe.callable-thenable",
      setup(context) {
        observe(context.lifetime, source, (() => thenable) as () => void);
      },
    });
    const host = createHost({ resourceAuthority });
    const change = host.change();
    change.install(plugin, { id: plugin.name });

    await host.apply(await host.plan(change));
    const failure = await host.start().catch((error: unknown) => error);
    expect(errorTree(failure)).toContainEqual(
      new TypeError("Observers must be synchronous; use owner.spawn() for async work"),
    );
    expect(source.subscriptionsDisposed).toBe(1);
  });

  it("leaves initial cleanup failure visible to owner rollback", async () => {
    const source = new ControlledReadable(1);
    const observerFailure = new Error("observer failed");
    const cleanupFailure = new Error("observation cleanup failed");
    const plugin = definePlugin({
      name: "observe.initial-cleanup-failure",
      setup(context) {
        observe(context.lifetime, source, (_value, lifetime) => {
          lifetime.defer(() => {
            throw cleanupFailure;
          });
          throw observerFailure;
        });
      },
    });
    const host = createHost({ resourceAuthority });
    const change = host.change();
    change.install(plugin, { id: plugin.name });

    await host.apply(await host.plan(change));
    const failure = await host.start().catch((error: unknown) => error);

    expect(errorTree(failure)).toEqual(expect.arrayContaining([observerFailure, cleanupFailure]));
  });

  it("fails initial subscription without running the observer", async () => {
    const source = new ControlledReadable(1);
    source.subscribeError = new Error("subscribe failed");
    const callback = vi.fn<() => void>();
    const plugin = definePlugin({
      name: "observe.subscribe-failure",
      setup(context) {
        observe(context.lifetime, source, callback);
      },
    });
    const host = createHost({ resourceAuthority });
    const change = host.change();
    change.install(plugin, { id: plugin.name });

    await host.apply(await host.plan(change));
    const failure = await host.start().catch((error: unknown) => error);
    expect(errorTree(failure)).toContain(source.subscribeError);
    expect(callback).not.toHaveBeenCalled();
  });

  it("stops and releases current resources after a read failure", async () => {
    const source = new ControlledReadable(1);
    const trace: string[] = [];
    const logger = observeHostErrors();
    const plugin = definePlugin({
      name: "observe.read-retry",
      setup(context) {
        observe(context.lifetime, source, (value, lifetime) => {
          trace.push(`start:${value}`);
          lifetime.defer(() => trace.push(`stop:${value}`));
        });
      },
    });
    const host = createHost({ resourceAuthority, log: logger.log });
    const change = host.change();
    change.install(plugin, { id: plugin.name });
    await host.apply(await host.plan(change));
    await host.start();

    source.value = 2;
    source.getError = new Error("read failed");
    source.notify();
    await vi.waitFor(() => {
      expect(trace).toEqual(["start:1", "stop:1"]);
      expect(source.subscriptionsDisposed).toBe(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ message: "read failed" }),
      );
    });

    source.notify();
    await tick();
    expect(trace).toEqual(["start:1", "stop:1"]);
    await host.stop();
  });

  it("stops permanently when the previous resources cannot be released", async () => {
    const source = new ControlledReadable(1);
    const trace: string[] = [];
    const logger = observeHostErrors();
    const plugin = definePlugin({
      name: "observe.cleanup-failure",
      setup(context) {
        observe(context.lifetime, source, (value, lifetime) => {
          trace.push(`start:${value}`);
          lifetime.defer(() => {
            trace.push(`stop:${value}`);
            throw new Error(`defer:${value}`);
          });
        });
      },
    });
    const host = createHost({ resourceAuthority, log: logger.log });
    const change = host.change();
    change.install(plugin, { id: plugin.name });
    await host.apply(await host.plan(change));
    await host.start();

    source.value = 2;
    source.notify();
    await vi.waitFor(() => expect(source.subscriptionsDisposed).toBe(1));
    source.value = 3;
    source.notify();
    await tick();

    expect(trace).toEqual(["start:1", "stop:1"]);
    expect(source.subscriptionsDisposed).toBe(1);
    const failures: unknown[] = logger.error.mock.calls.map(([failure]) => failure);
    const quarantines = failures.filter(isQuarantineFailure);
    const taskFailures = failures.filter((failure) => !isQuarantineFailure(failure));
    expect(quarantines).toHaveLength(1);
    expect(taskFailures).toHaveLength(1);
    for (const failure of [...taskFailures, ...quarantines])
      expect(errorTree(failure)).toContainEqual(new Error("defer:1"));
    expect(host.status).toBe("quarantined");
    const revision = host.stateRevision;
    await expect(host.stop()).rejects.toMatchObject({
      code: "HOST_QUARANTINED",
      details: { outcome: "quarantined" },
    });
    expect(host.status).toBe("quarantined");
    expect(host.stateRevision).toBe(revision);
    expect(trace).toEqual(["start:1", "stop:1"]);
    expect(logger.error).toHaveBeenCalledTimes(failures.length);
  });

  it("cleans a failed replacement and stops the observation", async () => {
    const source = new ControlledReadable(1);
    const trace: string[] = [];
    const logger = observeHostErrors();
    let fail = true;
    const plugin = definePlugin({
      name: "observe.callback-retry",
      setup(context) {
        observe(context.lifetime, source, (value, lifetime) => {
          trace.push(`start:${value}`);
          lifetime.defer(() => trace.push(`stop:${value}`));
          if (value === 2 && fail) {
            fail = false;
            throw new Error("observer failed");
          }
        });
      },
    });
    const host = createHost({ resourceAuthority, log: logger.log });
    const change = host.change();
    change.install(plugin, { id: plugin.name });
    await host.apply(await host.plan(change));
    await host.start();

    source.value = 2;
    source.notify();
    await vi.waitFor(() => {
      expect(trace).toEqual(["start:1", "stop:1", "start:2", "stop:2"]);
      expect(source.subscriptionsDisposed).toBe(1);
    });

    source.notify();
    await tick();
    expect(trace).toEqual(["start:1", "stop:1", "start:2", "stop:2"]);
    await host.stop();
  });

  it("releases source, observer and value after an observation stops", async () => {
    const fixture = await createStoppedObservationRetentionFixture();
    try {
      await expectCollected(fixture.references);
    } finally {
      await fixture.host.stop();
    }
  });

  it("stops when a failed replacement cannot clean its partial resources", async () => {
    const source = new ControlledReadable(1);
    const trace: string[] = [];
    const logger = observeHostErrors();
    const observerFailure = new Error("observer failed");
    const cleanupFailure = new Error("partial cleanup failed");
    const plugin = definePlugin({
      name: "observe.failed-replacement-cleanup",
      setup(context) {
        observe(context.lifetime, source, (value, lifetime) => {
          trace.push(`start:${value}`);
          lifetime.defer(() => {
            trace.push(`stop:${value}`);
            if (value === 2) throw cleanupFailure;
          });
          if (value === 2) throw observerFailure;
        });
      },
    });
    const host = createHost({ resourceAuthority, log: logger.log });
    const change = host.change();
    change.install(plugin, { id: plugin.name });
    await host.apply(await host.plan(change));
    await host.start();

    source.value = 2;
    source.notify();
    await vi.waitFor(() => {
      expect(trace).toEqual(["start:1", "stop:1", "start:2", "stop:2"]);
      expect(source.subscriptionsDisposed).toBe(1);
    });
    const failures: unknown[] = logger.error.mock.calls.map(([failure]) => failure);
    const quarantines = failures.filter(isQuarantineFailure);
    const taskFailures = failures.filter((failure) => !isQuarantineFailure(failure));
    expect(quarantines).toHaveLength(1);
    expect(taskFailures).toHaveLength(1);
    expect(errorTree(taskFailures[0])).toEqual(
      expect.arrayContaining([observerFailure, cleanupFailure]),
    );
    expect(errorTree(quarantines[0])).toContain(cleanupFailure);
    expect(host.status).toBe("quarantined");
    const revision = host.stateRevision;
    await expect(host.stop()).rejects.toMatchObject({
      code: "HOST_QUARANTINED",
      details: { outcome: "quarantined" },
    });
    expect(host.status).toBe("quarantined");
    expect(host.stateRevision).toBe(revision);
    expect(trace).toEqual(["start:1", "stop:1", "start:2", "stop:2"]);
    expect(logger.error).toHaveBeenCalledTimes(failures.length);
  });
});

async function createStoppedObservationRetentionFixture() {
  let value: object | undefined = {};
  let source: ControlledReadable<object | undefined> | undefined = new ControlledReadable(value);
  let observer: ((value: object | undefined) => void) | undefined = () => undefined;
  const references = {
    source: new WeakRef(source),
    observer: new WeakRef(observer),
    value: new WeakRef(value),
  };
  const declaration: {
    source: ControlledReadable<object | undefined> | undefined;
    observer: ((value: object | undefined) => void) | undefined;
  } = { source, observer };
  const host = createHost({ resourceAuthority, log: observeHostErrors().log });
  const change = host.change();
  change.install(
    definePlugin({
      name: "observe.stopped-retention",
      setup(context) {
        const currentSource = declaration.source;
        const currentObserver = declaration.observer;
        if (!currentSource || !currentObserver) throw new Error("Observation fixture was released");
        observe(context.lifetime, currentSource, currentObserver);
      },
    }),
    { id: "observe.stopped-retention" },
  );
  await host.apply(await host.plan(change));
  await host.start();

  source.getError = new Error("stop observation");
  source.notify();
  await vi.waitFor(() => expect(source?.subscriptionsDisposed).toBe(1));

  source.value = undefined;
  declaration.source = undefined;
  declaration.observer = undefined;
  source = undefined;
  observer = undefined;
  value = undefined;
  return { host, references };
}

it("observes only the latest value after asynchronous cleanup completes", async () => {
  const source = new ControlledReadable("A");
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const host = createHost({ resourceAuthority });
  const change = host.change();
  change.install(
    definePlugin({
      name: "observe.latest",
      setup(context) {
        observe(context.lifetime, source, (value, child) => {
          seen.push(value);
          child.defer(async () => {
            if (value === "A") {
              cleaning.resolve();
              await release.promise;
            }
          });
        });
      },
    }),
    { id: "observe.latest" },
  );
  await host.apply(await host.plan(change));
  await host.start();
  source.value = "B";
  source.notify();
  await cleaning.promise;
  source.value = "C";
  source.notify();
  release.resolve();
  await tick();
  expect(seen).toEqual(["A", "C"]);
  await host.stop();
});

it("keeps failed unsubscription owned after a source read stops the drain", async () => {
  let notify!: () => void;
  let broken = false;
  const releaseError = new Error("subscription still active");
  const release = vi.fn<() => never>(() => {
    throw releaseError;
  });
  const reported = Promise.withResolvers<unknown>();
  const quarantined = Promise.withResolvers<DougongError<"HOST_QUARANTINED">>();
  const source: Readable<number> = {
    get() {
      if (broken) throw new Error("read failed");
      return 1;
    },
    subscribe(listener) {
      notify = listener;
      return disposable(release);
    },
  };
  const host = createHost({
    resourceAuthority,
    onError(error) {
      reported.resolve(error);
      if (isQuarantineFailure(error)) quarantined.resolve(error);
    },
    installations: [
      {
        id: "observer",
        plugin: definePlugin({
          name: "observer",
          setup({ lifetime }) {
            observe(lifetime, source, () => undefined);
          },
        }),
      },
    ],
  });
  await host.start();
  broken = true;
  notify();
  expect(errorTree(await reported.promise)).toContain(releaseError);
  expect(errorTree(await quarantined.promise)).toContain(releaseError);
  expect(host.status).toBe("quarantined");
  const revision = host.stateRevision;
  const retained = host.diagnostics.get().unresolved;
  expect(retained.map((entry) => entry.installation)).toEqual(["observer"]);
  expect(retained[0]?.lifetime.unresolved).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "cleanup",
        error: expect.objectContaining({ message: releaseError.message }),
      }),
    ]),
  );
  const failure = await host.stop().catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: "HOST_QUARANTINED" });
  expect(host.stateRevision).toBe(revision);
  expect(release).toHaveBeenCalledOnce();
});

it.each(["bridge", "observe"] as const)(
  "releases the owner registration after clean %s construction failure",
  async (adapter) => {
    let attach!: () => void;
    const failed = new Error("post-attachment read failed");
    let subscribed = false;
    const source: Readable<number> = {
      get() {
        if (subscribed) throw failed;
        return 0;
      },
      subscribe() {
        subscribed = true;
        return disposable(() => {
          subscribed = false;
        });
      },
    };
    const host = createHost({
      resourceAuthority,
      installations: [
        {
          id: "owner",
          plugin: definePlugin({
            name: "owner",
            setup({ lifetime }) {
              attach = () => {
                if (adapter === "bridge") bridge(lifetime, source);
                else observe(lifetime, source, () => undefined);
              };
            },
          }),
        },
      ],
    });
    await host.start();
    const before = host.diagnostics.get().installations[0]!.lifetime!;
    expect(attach).toThrow(failed);
    await tick();
    expect(subscribed).toBe(false);
    expect(host.diagnostics.get().installations[0]?.lifetime).toEqual(before);
    await host.stop();
  },
);
