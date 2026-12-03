import { expect, it } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { createHost, definePlugin } from "dougong";
import { createPlatform } from "../src";
import { select, withDiagnosticsSubscription } from "./fixtures";

it("detaches terminal capabilities after failed withdrawal while the Host retains its listener", async () => {
  const host = createHost();
  const failure = new Error("withdrawal failed before releasing its source subscription");
  let subscription: Disposable | undefined;
  let withdrawal: WeakRef<Disposable>;
  const observed = withDiagnosticsSubscription(host, (listener) => {
    subscription = host.diagnostics.subscribe(listener);
    const handle = {
      [Symbol.dispose]() {
        throw failure;
      },
    };
    withdrawal = new WeakRef(handle);
    return handle;
  });
  async function rejectDisposal() {
    const load = () => definePlugin({ name: "sample", setup() {} });
    const authorize = () => {};
    const onError = () => {};
    const platform = createPlatform({
      id: "failed-withdrawal",
      host: observed,
      apiVersion: "1.0.0",
      load,
      authorize,
      onError,
    });
    await expect(platform[Symbol.asyncDispose]()).rejects.toBe(failure);
    return {
      view: platform.diagnostics,
      references: {
        platform: new WeakRef(platform),
        load: new WeakRef(load),
        authorize: new WeakRef(authorize),
        onError: new WeakRef(onError),
        withdrawal,
      },
    };
  }
  try {
    const { view, references } = await rejectDisposal();
    await expectCollected(references);
    expect(view.get().status).toBe("disposed");
    await host.start();
  } finally {
    subscription?.[Symbol.dispose]();
    await host.stop();
  }
});

it("detaches terminal handles, diagnostic views and historical failures from live capabilities", async () => {
  const fixture = await createDetachedViews();
  await expectCollected(fixture.references);
  expect(fixture.registration.status).toBe("removed");
  expect(fixture.snapshot?.status).toBe("failed");
  expect(fixture.diagnostics.get().status).toBe("disposed");
  fixture.subscription[Symbol.dispose]();
});

async function createDetachedViews() {
  const host = createHost();
  const load = () => {
    throw new Error("historical failure", { cause: host });
  };
  const platform = createPlatform({ id: "retention", host, apiVersion: "1.0.0", load });
  const registration = await select(platform, "sample", "unused");
  await platform.activate([registration]).catch(() => undefined);
  const diagnostics = platform.diagnostics;
  const snapshot = diagnostics.get().registrations.sample;
  const subscription = diagnostics.subscribe(() => {
    void host;
    void load;
    void platform;
  });
  const references = {
    host: new WeakRef(host),
    load: new WeakRef(load),
    platform: new WeakRef(platform),
  };
  await platform[Symbol.asyncDispose]();
  return { registration, diagnostics, subscription, snapshot, references };
}

const preparationPhases = ["load", "module", "validation", "activate"] as const;

it.each(preparationPhases)(
  "terminal Platform releases its artifact and ports despite abandoned %s that never settles",
  async (phase) => {
    const pending = Promise.withResolvers<never>();
    await expectCollected(await abandonPreparation(phase, pending.promise));
    pending.reject(new Error("late"));
  },
);

async function abandonPreparation(
  phase: (typeof preparationPhases)[number],
  pending: Promise<never>,
) {
  const entered = Promise.withResolvers<void>();
  const stall = () => {
    entered.resolve();
    return pending;
  };
  const logger = () => {};
  const host = createHost({ log: logger });
  const load = (_reference: object, signal: AbortSignal) => {
    signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
    if (phase === "module") return stall();
    return definePlugin({
      name: "example",
      configuration: {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (input) => (phase === "validation" ? stall() : { value: input }),
        },
      },
      setup() {},
    });
  };
  const reference = {};
  const platform = createPlatform({
    id: "retention",
    apiVersion: "1.0.0",
    host,
    load,
    authorize({ operation }, signal) {
      signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
      return phase === operation ? stall() : undefined;
    },
  });
  const [chosen] = await platform.select([
    platform.catalog.add({
      revision: "v1",
      manifest: { name: "example", version: "1.0.0" },
      reference,
    }),
  ]);
  const activation = platform.activate([chosen]).catch((error: unknown) => error);
  await entered.promise;
  await platform[Symbol.asyncDispose]();
  expect(await activation).toMatchObject({ name: "AbortError" });
  expect(host.installation(chosen.id)).toBeUndefined();
  return {
    logger: new WeakRef(logger),
    reference: new WeakRef(reference),
    load: new WeakRef(load),
    host: new WeakRef(host),
    platform: new WeakRef(platform),
  };
}

it("a retained Catalog releases its Platform and delivery ports after disposal", async () => {
  async function dispose() {
    const host = createHost();
    const load = () => {};
    const platform = createPlatform({ id: "catalog", apiVersion: "1.0.0", host, load });
    const { catalog } = platform;
    await platform[Symbol.asyncDispose]();
    return {
      catalog,
      references: {
        platform: new WeakRef(platform),
        host: new WeakRef(host),
        load: new WeakRef(load),
      },
    };
  }
  const { catalog, references } = await dispose();
  await expectCollected(references);
  expect(catalog.list()).toEqual([]);
});

it("releases loading, admission and error reporting callbacks while application code retains the disposed Platform", async () => {
  async function dispose() {
    const load = () => definePlugin({ name: "sample", setup() {} });
    const authorize = () => {};
    const onError = () => {};
    const host = createHost();
    const platform = createPlatform({
      id: "retained",
      host,
      apiVersion: "1.0.0",
      load,
      authorize,
      onError,
    });
    await platform.activate([await select(platform, "sample", "one")]);
    await platform[Symbol.asyncDispose]();
    return {
      platform,
      references: {
        host: new WeakRef(host),
        load: new WeakRef(load),
        authorize: new WeakRef(authorize),
        onError: new WeakRef(onError),
      },
    };
  }
  const { platform, references } = await dispose();
  await expectCollected(references);
  expect(platform.status).toBe("disposed");
});
