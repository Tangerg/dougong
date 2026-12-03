import { capturePluginDeclaration } from "../src/advanced";
import { runInNewContext } from "node:vm";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { expect, it, vi } from "vitest";
import { createHost, definePlugin, optional, service } from "../src/index";

it("captures plugin declarations and configuration before external mutation", async () => {
  const token = service<number>("capture/value");
  const requirements = { input: optional(token) };
  const configuration = { port: 1 };
  const setup = vi.fn<(_context: unknown, _configuration: unknown) => void>();
  const plugin = definePlugin({ name: "capture", requires: requirements, setup });
  const host = createHost();
  const initial = host.change();
  initial.install(plugin, { id: "a", configuration });
  await host.apply(await host.plan(initial));
  configuration.port = 2;
  requirements.input = optional(service<number>("capture/other"));
  await host.start();
  expect(setup.mock.calls[0]?.[0]).toMatchObject({ dependencies: { input: undefined } });
  expect(setup.mock.calls[0]?.[1]).toEqual({ port: 1 });
  await host.stop();
});

it("reuses an owned declaration while independently capturing each mutable input", () => {
  const raw = { name: "first", setup() {} };
  const first = definePlugin(raw);
  raw.name = "second";
  const second = definePlugin(raw);

  expect(first.name).toBe("first");
  expect(second.name).toBe("second");
  expect(definePlugin(first)).toBe(first);
  expect(definePlugin(second)).toBe(second);
});

it("captures update configuration when staged and validator output when planned", async () => {
  const seen: unknown[] = [];
  const output = { value: 1 };
  const schema: StandardSchemaV1<{ input: number }, { value: number }> = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: output }) },
  };
  const plugin = definePlugin({
    name: "capture",
    configuration: schema,
    setup(_context, configuration) {
      seen.push(configuration);
    },
  });
  const host = createHost();
  const initial = host.change();
  initial.install(plugin, { id: "a", configuration: { input: 1 } });
  await host.apply(await host.plan(initial));
  await host.start();
  const configuration = { input: 2 };
  const change = host.change();
  change.configure(host.installation("a")!, configuration);
  configuration.input = 3;
  const plan = await host.plan(change);
  output.value = 9;
  await host.apply(plan);
  expect(seen).toEqual([{ value: 1 }, { value: 1 }]);
  expect(Object.isFrozen(seen[1])).toBe(true);
  await host.stop();
});

it("replaces source atomically with implementation and preserves it for configuration-only updates", async () => {
  const plugin = definePlugin({ name: "a", setup() {} });
  const host = createHost();
  const initial = host.change();
  initial.install(plugin, { id: "a", origin: { version: "1" } });
  await host.apply(await host.plan(initial));
  const id = host.installation("a")!;
  const first = host.change();
  first.configure(id, { x: 1 });
  await host.apply(await host.plan(first));
  expect(id.origin).toEqual({ version: "1" });
  const second = host.change();
  second.replace(id, { plugin, origin: { version: "2" } });
  await host.apply(await host.plan(second));
  expect(id.origin).toEqual({ version: "2" });
  const third = host.change();
  third.replace(id, { plugin });
  await host.apply(await host.plan(third));
  expect(id.origin).toBeUndefined();
});

it.each(["omitted", "replacement-undefined", "configuration-undefined"] as const)(
  "applies schema defaults and projects the origin for %s input",
  async (mode) => {
    const received: string[] = [];
    const schema: StandardSchemaV1<string | undefined, string> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (input) => ({ value: input === undefined ? "default" : String(input) }),
      },
    };
    const original = definePlugin({
      name: "original",
      configuration: schema,
      setup(_context, value) {
        received.push(value);
      },
    });
    const replacement = definePlugin({
      name: "replacement",
      configuration: schema,
      setup(_context, value) {
        received.push(value);
      },
    });
    const origin = { revision: "original" };
    const host = createHost();
    const initial = host.change();
    initial.install(original, { id: "configured", configuration: "captured", origin });
    await host.apply(await host.plan(initial));
    try {
      await host.start();
      const installation = host.installation("configured")!;
      const change = host.change();
      if (mode === "omitted") change.replace(installation, { plugin: replacement });
      else if (mode === "replacement-undefined")
        change.replace(installation, { plugin: replacement, configuration: undefined });
      else change.configure(installation, undefined);
      const plan = await host.plan(change);
      expect(plan.report.operations[0]?.kind).toBe(
        mode === "configuration-undefined" ? "configure" : "replace",
      );
      await host.apply(plan);
      expect(received).toEqual(["captured", "default"]);
      expect(installation.origin).toEqual(mode === "configuration-undefined" ? origin : undefined);
    } finally {
      await host.stop();
    }
  },
);

it("accepts the same cross-realm Contract identity for provisions, requirements and borrowing", async () => {
  const token = runInNewContext(
    'Object.freeze({kind: "service", id: "realm/value"})',
  ) as ReturnType<typeof service<number>>;
  const provider = definePlugin({
    name: "provider",
    provides: { value: token },
    setup: () => ({ value: 7 }),
  });
  const received = vi.fn<(value: number) => void>();
  const consumer = definePlugin({
    name: "consumer",
    requires: { value: token },
    setup: ({ dependencies }) => received(dependencies.value),
  });
  const host = createHost();
  const initial = host.change();
  initial.install(provider, { id: "provider" });
  initial.install(consumer, { id: "consumer" });
  await host.apply(await host.plan(initial));
  try {
    await host.start();
    expect(received).toHaveBeenCalledExactlyOnceWith(7);
    expect(await host.use(token, (value) => value)).toBe(7);
  } finally {
    await host.stop();
  }
});

it("runs a foreign-realm Plugin with its own declarations, configuration and provided values", async () => {
  const token = service<number>("realm/configured");
  const plugin = capturePluginDeclaration(
    runInNewContext(
      `({
      name: "provider",
      provides: { value: token },
      configuration: { "~standard": {
        version: 1, vendor: "foreign",
        validate: configuration => ({ value: { output: configuration.input + 1 } }),
      } },
      setup: (_context, configuration) => ({ value: configuration.output }),
    })`,
      { token },
    ),
  );
  const host = createHost();
  const change = host.change();
  change.install(plugin, { id: "provider", configuration: { input: 7 } });
  await host.apply(await host.plan(change));
  try {
    await host.start();
    expect(await host.use(token, (value) => value)).toBe(8);
  } finally {
    await host.stop();
  }
});

it("captures optional token identity only once during use", async () => {
  const token = service<number>("capture/optional");
  const host = createHost();
  const initial = host.change();
  initial.install(definePlugin({ name: "a", provides: { token }, setup: () => ({ token: 7 }) }), {
    id: "a",
  });
  await host.apply(await host.plan(initial));
  await host.start();
  const wrapper = optional(token);
  expect(await host.use(wrapper, (value) => value)).toBe(7);
  await host.stop();
});

it("preserves Standard Schema options and method identity through capture", () => {
  const validate = vi.fn<StandardSchemaV1.Props<unknown, unknown>["validate"]>(
    (_input, options) => ({
      value: options?.libraryOptions?.mode,
    }),
  );
  const standard = { version: 1 as const, vendor: "test", validate };
  const plugin = definePlugin({
    name: "validation.options",
    configuration: { "~standard": standard },
    setup() {},
  });
  const options = { libraryOptions: { mode: "strict" } };
  expect(plugin.configuration!["~standard"].validate(null, options)).toEqual({ value: "strict" });
  expect(validate.mock.contexts).toEqual([standard]);
  expect(validate).toHaveBeenCalledExactlyOnceWith(null, options);
});

it("retains the committed identity when a Plan reuses its installation ID", async () => {
  const host = createHost();
  const plugin = definePlugin({ name: "unique", setup() {} });
  const initial = host.change();
  const committed = initial.install(plugin, { id: "same" });
  await host.apply(await host.plan(initial));
  const change = host.change();
  change.remove(committed);
  const replacement = change.install(plugin, { id: committed.id });
  await expect(host.plan(change)).rejects.toMatchObject({ code: "INSTALLATION_CONFLICT" });
  expect(host.installation(committed.id)).toBe(committed);
  expect(replacement.status).toBe("removed");
});
