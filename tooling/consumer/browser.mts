import { asyncDisposeSymbol, createHost, definePlugin, service } from "dougong";
import { onAbort, waitForResult } from "dougong/advanced";
import { computed, disposeSymbol, observe, signal, type Readable } from "@dougongjs/reactive";
import { createPlatform, memoryLoader } from "@dougongjs/platform";
import { verifyObservationBoundary } from "./observation-boundary.mjs";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function verifyCancellation() {
  const reason = { operation: "browser cancellation" };
  const source = new AbortController();
  source.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
  let detachedCalls = 0;
  const remove = onAbort(source.signal, () => detachedCalls++);
  const retained: unknown[] = [];
  const retain = onAbort(source.signal, (value) => retained.push(value));
  const work = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<AbortSignal>();
  const wait = waitForResult(source.signal, (child) => {
    entered.resolve(child);
    return work.promise;
  });
  const child = await entered.promise;
  remove();
  source.abort(reason);
  assert(
    (await wait.catch((error: unknown) => error)) === reason && child.reason?.name === "AbortError",
    "Cancelling work lost the caller or adapter reason",
  );
  work.resolve();
  assert(
    detachedCalls === 0 && retained.length === 1 && retained[0] === reason,
    "Detaching an abort observation changed another observation or its reason",
  );
  retain();
}

function verifySubscriptions() {
  const source = signal(1);
  const doubled = computed(() => source.get() * 2);
  const values: number[] = [];
  const subscription: Disposable = doubled.subscribe(() => values.push(doubled.get()));
  source.set(2);
  subscription[disposeSymbol]();
  source.set(3);
  assert(
    values.length === 1 && values[0] === 4 && doubled.get() === 6,
    "Browser subscriptions failed to update or detach through the disposal protocol",
  );
}

function assertComputedRejectsAsync(value: unknown) {
  let failure: unknown;
  try {
    computed(() => value).get();
  } catch (error) {
    failure = error;
  }
  assert(
    failure instanceof TypeError &&
      failure.message === "Computed signal calculations must be synchronous",
    "An asynchronous result bypassed the browser computed boundary",
  );
}

async function verifySynchronousResults() {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  try {
    const foreignWindow = iframe.contentWindow;
    assert(foreignWindow, "Browser consumer could not create a separate Promise realm");
    for (const PromiseConstructor of [Promise, foreignWindow.window.Promise]) {
      const pending = PromiseConstructor.withResolvers<void>();
      // oxlint-disable-next-line unicorn/no-thenable -- An SDK decoration must not intercept native settlement.
      Object.defineProperty(pending.promise, "then", {
        get() {
          throw new Error("Read SDK then");
        },
      });
      assertComputedRejectsAsync(pending.promise);
      pending.reject(new Error("Asynchronous calculation rejection"));
    }
    // Both realms must survive the rejection-reporting task so pageerror can expose a leak.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } finally {
    iframe.remove();
  }
}

async function verifyResources() {
  const values = signal(1);
  const observations: number[] = [];
  const released: string[] = [];
  const failures: unknown[] = [];
  const releaseStarted = Promise.withResolvers<void>();
  const allowRelease = Promise.withResolvers<void>();
  const replaced = Promise.withResolvers<void>();
  const observedValues: Readable<number> = {
    get: () => values.get(),
    subscribe(listener) {
      const subscription = values.subscribe(listener);
      return {
        [disposeSymbol]() {
          subscription[disposeSymbol]();
          released.push("subscription");
        },
      };
    },
  };
  const owner = definePlugin({
    name: "browser.owner",
    setup({ lifetime }) {
      lifetime.defer(() => released.push("owner"));
      observe(lifetime, observedValues, (value, child) => {
        observations.push(value);
        child.defer(async () => {
          if (value === 1) {
            releaseStarted.resolve();
            await allowRelease.promise;
          }
          released.push(`observation:${value}`);
        });
        if (value === 2) replaced.resolve();
      });
    },
  });
  const host = createHost({
    onError(error) {
      failures.push(error);
    },
  });
  const initial = host.change();
  initial.install("owner", { plugin: owner });
  await host.apply(await host.plan(initial));
  try {
    await host.start();
    values.set(2);
    await releaseStarted.promise;
    assert(observations.length === 1, "Observation replaced an owner before cleanup completed");
    allowRelease.resolve();
    await replaced.promise;
    assert(
      Object.is(observations.length, 2) && released[0] === "observation:1",
      "Observation replaced its resource before the previous owner finished",
    );

    const counterService = service<{ value: number }>("browser/counter");
    const counter = definePlugin({
      name: "browser.counter",
      provides: { counter: counterService },
      setup({ lifetime }) {
        lifetime.defer(() => released.push("counter"));
        return { counter: { value: 7 } };
      },
    });
    const reference = "counter-module";
    const platform = createPlatform({
      id: "browser-delivery",
      host,
      apiVersion: "1.0.0",
      load: memoryLoader([[reference, counter]]),
    });
    try {
      const artifact = platform.catalog.add({
        revision: "counter-build-1",
        manifest: { name: counter.name, version: "1.0.0" },
        reference,
      });
      const [registration] = await platform.select([artifact]);
      const baseline = await host.plan(host.change());
      assert(
        platform.preview("startup").selections[0]?.registrationId === registration.id,
        "Event preview missed the selected Registration",
      );
      await platform.activate("startup");
      assert(
        baseline.revisionSignal.aborted && baseline.revisionSignal.reason?.code === "PLAN_STALE",
        "Activation did not invalidate the browser consumer's previous Plan",
      );
      assert(
        registration.snapshot?.activeOrigin?.revision === artifact.origin.revision &&
          (await host.use(counterService, (counter) => counter.value)) === 7,
        "Browser activation separated the committed service from its artifact origin",
      );
    } finally {
      await platform[asyncDisposeSymbol]();
    }
    assert(
      released.filter((item) => item === "counter").length === 1,
      "Platform failed to release its installation exactly once",
    );
  } finally {
    allowRelease.resolve();
    await host[asyncDisposeSymbol]();
  }
  values.set(3);
  assert(
    Object.is(observations.length, 2) &&
      released.filter((item) => item === "subscription").length === 1 &&
      released.filter((item) => item === "observation:1").length === 1 &&
      released.filter((item) => item === "observation:2").length === 1 &&
      released.filter((item) => item === "owner").length === 1,
    "Host shutdown did not detach observation and release its owned resources exactly once",
  );
  if (failures.length) throw new AggregateError(failures, "Browser Host reported failures");
}

export async function verifyBrowserConsumer() {
  await verifyCancellation();
  verifySubscriptions();
  await verifySynchronousResults();
  await verifyResources();
  await verifyObservationBoundary();
}
