import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import {
  ConfigurationValidationError,
  captureConfiguration,
  createHost,
  definePlugin,
  type InstallationDeclaration,
} from "../src/index";

function schemaReturning(result: unknown): StandardSchemaV1<unknown, unknown> {
  return {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => result as never,
    },
  };
}

async function validateWith(schema: StandardSchemaV1<unknown, unknown>, configuration: unknown) {
  const plugin = definePlugin({
    name: "test.configuration-protocol",
    configuration: schema,
    setup: () => undefined,
  });
  const host = createHost();
  const initial = host.change();
  initial.install("configuration", { plugin, configuration });
  return host.plan(initial).then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("Plugin configuration validation", () => {
  it.each([false, true])(
    "preserves paired input through installation and replacement (configured: %s)",
    async (configured) => {
      const received: unknown[] = [];
      const schema: StandardSchemaV1<string, number> = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (input) => ({ value: Number(input) }),
        },
      };
      const parsed = definePlugin({
        name: "configuration.parsed",
        configuration: schema,
        setup(_context, configuration) {
          received.push(configuration);
        },
      });
      const unconfigured = definePlugin({
        name: "configuration.unconfigured",
        setup(_context, configuration) {
          received.push(configuration);
        },
      });
      const declaration: InstallationDeclaration<typeof parsed | typeof unconfigured> = configured
        ? { plugin: parsed, configuration: "42" }
        : { plugin: unconfigured };
      const host = createHost();
      const change = host.change();
      const installation = change.install("selected", declaration);

      try {
        await host.apply(await host.plan(change));
        await host.start();
        expect(installation.status).toBe("running");
        expect(received).toEqual(configured ? [42] : [undefined]);

        const replacement = configured
          ? { plugin: unconfigured }
          : { plugin: parsed, configuration: "43" };
        const update = host.change();
        update.replace(installation, replacement);
        await host.apply(await host.plan(update));
        expect(received).toEqual(configured ? [42, undefined] : [undefined, 43]);
      } finally {
        await host.stop();
      }
    },
  );

  it.each([[[]], ["origin"], [null], [1]])(
    "rejects an Installation origin %j that is not a data record",
    (origin) => {
      const change = createHost().change();
      const plugin = definePlugin({ name: "configuration.origin", setup: () => undefined });
      expect(() => change.install("origin", { plugin, origin: origin as never })).toThrow(
        "Installation origin must be a data record",
      );
    },
  );

  it("validates a staged declaration when Object.prototype contains a configuration", async () => {
    const setup = vi.fn<(value: unknown) => void>();
    const plugin = definePlugin({
      name: "configuration.own-output",
      configuration: schemaReturning({ value: "validated" }),
      setup(_context, value) {
        setup(value);
      },
    });
    const host = createHost();
    const change = host.change();
    change.install("own-output", { plugin, configuration: "input" });
    let plan;
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, "configuration");
    Object.defineProperty(Object.prototype, "configuration", {
      value: "inherited",
      configurable: true,
      writable: true,
    });
    try {
      plan = await host.plan(change);
    } finally {
      if (previous) Object.defineProperty(Object.prototype, "configuration", previous);
      else Reflect.deleteProperty(Object.prototype, "configuration");
    }
    await host.apply(plan);
    try {
      await host.start();
      expect(setup).toHaveBeenCalledWith("validated");
    } finally {
      await host.stop();
    }
  });

  it("keeps the validated output across restarts and releases the staging input", async () => {
    let validatedInput!: WeakRef<object>;
    let validations = 0;
    const validate = (input: unknown) => {
      validations++;
      if (!input || typeof input !== "object") throw new TypeError("Expected a record");
      validatedInput = new WeakRef(input);
      return { value: Object.keys(input).length };
    };
    const schema: StandardSchemaV1<Record<string, string>, number> = {
      "~standard": { version: 1, vendor: "test", validate },
    };
    const received: number[] = [];
    const plugin = definePlugin({
      name: "configuration.summary",
      configuration: schema,
      setup(_context, value) {
        received.push(value);
      },
    });
    const host = createHost();
    const initial = host.change();
    const installation = initial.install("summary", {
      plugin,
      configuration: { field: "private" },
    });
    await host.apply(await host.plan(initial));
    try {
      await host.start();
      await expectCollected({ validatedInput });
      await host.stop();
      await host.start();
      expect(installation.status).toBe("running");
      expect(received).toEqual([1, 1]);
      expect(validations).toBe(1);
    } finally {
      await host.stop();
    }
  });

  it.each([
    ["promise", Promise.resolve(1)],
    ["function", () => 1],
    ["date", new Date(0)],
    ["map", new Map()],
    ["set", new Set()],
    ["infinity", Infinity],
    ["NaN", NaN],
    ["bigint", 1n],
    ["symbol", Symbol("configuration")],
    ["sparse array", Array(2)],
    ["sparse array with an inherited default", Object.setPrototypeOf(Array(1), ["default"])],
    ["undefined array item", [undefined]],
  ])("rejects %s outside the immutable configuration value domain", (_label, value) => {
    expect(() => captureConfiguration(value)).toThrow(TypeError);
  });

  it("copies records and dense arrays without retaining caller mutation", () => {
    const input = { values: [1, { enabled: true }], optional: undefined };
    const reversed = input.values.toReversed();
    input.values[Symbol.iterator] = () => reversed.values();
    const captured = captureConfiguration(input);
    input.values[0] = 9;
    expect(captured).toEqual({ values: [1, { enabled: true }] });
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen((captured as { values: unknown }).values)).toBe(true);
    expect(captureConfiguration(undefined)).toBeUndefined();
    expect(captureConfiguration(null)).toBeNull();
    expect(captureConfiguration("text")).toBe("text");
    expect(captureConfiguration(false)).toBe(false);
  });

  it("captures mutable schema output before setup receives its deeply readonly view", async () => {
    interface Output {
      nested: { count: number };
      values: number[];
    }
    const output: Output = { nested: { count: 1 }, values: [1, 2] };
    const validate = vi.fn<StandardSchemaV1<string, Output>["~standard"]["validate"]>(() => ({
      value: output,
    }));
    const schema: StandardSchemaV1<string, Output> = {
      "~standard": { version: 1, vendor: "test", validate },
    };
    const received = vi.fn<(configuration: unknown) => void>();
    const plugin = definePlugin({
      name: "configuration.readonly-output",
      configuration: schema,
      setup(_context, configuration) {
        expect(Object.isFrozen(configuration)).toBe(true);
        expect(Object.isFrozen(configuration.nested)).toBe(true);
        expect(Object.isFrozen(configuration.values)).toBe(true);
        received(configuration);
      },
    });
    const host = createHost();
    const change = host.change();
    change.install("configured", { plugin, configuration: "input" });
    const plan = await host.plan(change);
    output.nested.count = 9;
    output.values.push(3);
    try {
      await host.apply(plan);
      await host.start();
      expect(validate).toHaveBeenCalledExactlyOnceWith("input");
      expect(received).toHaveBeenCalledExactlyOnceWith({ nested: { count: 1 }, values: [1, 2] });
    } finally {
      await host.stop();
    }
  });

  it("rejects cycles but permits shared data", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => captureConfiguration(cyclic)).toThrow(/Circular configuration/);
    const shared = { enabled: true };
    const configuration = captureConfiguration({ options: shared, presets: [shared] }) as {
      readonly options: { readonly enabled: boolean };
      readonly presets: ReadonlyArray<{ readonly enabled: boolean }>;
    };
    shared.enabled = false;

    expect(configuration.options).toEqual({ enabled: true });
    expect(configuration.presets[0]).toBe(configuration.options);
    expect(Object.isFrozen(configuration.options)).toBe(true);
  });

  it("captures an enumerable getter once as an immutable configuration value", () => {
    const read = vi.fn<() => string>(() => "first");
    const shared = {
      get name() {
        return read();
      },
      [Symbol("metadata")]: () => undefined,
    };
    Object.defineProperty(shared, "internal", { value: () => undefined });
    const captured = captureConfiguration([shared, shared]) as ReadonlyArray<object>;
    read.mockReturnValue("second");
    expect(captured).toEqual([{ name: "first" }, { name: "first" }]);
    expect(captured[1]).toBe(captured[0]);
    expect(Object.getOwnPropertyDescriptor(captured[0]!, "name")).toEqual({
      value: "first",
      writable: false,
      enumerable: true,
      configurable: false,
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it("reuses captured subtrees while taking a fresh snapshot of external frozen records", () => {
    let revision = 1;
    const source = Object.freeze({
      get revision() {
        return revision;
      },
    });
    const first = captureConfiguration({ source }) as {
      readonly source: { readonly revision: number };
    };
    revision++;
    const second = captureConfiguration({ source, prior: first.source }) as {
      readonly source: { readonly revision: number };
      readonly prior: object;
    };
    expect(first.source.revision).toBe(1);
    expect(second.source.revision).toBe(2);
    expect(second.prior).toBe(first.source);
    expect(captureConfiguration(first)).toBe(first);
  });

  it("captures deeply nested records and arrays without the JavaScript call stack", () => {
    let value: unknown = "leaf";
    for (let index = 0; index < 6000; index++) value = { child: [value] };
    let copy = captureConfiguration(value);
    for (let index = 0; index < 6000; index++) {
      const record = copy as { child: readonly [typeof copy] };
      if (!Object.isFrozen(record) || !Object.isFrozen(record.child))
        throw new Error("Mutable configuration");
      [copy] = record.child;
    }
    expect(copy).toBe("leaf");
  });

  it("rejects unsupported input before planning can execute setup", () => {
    const setup = vi.fn<() => undefined>(() => undefined);
    const plugin = definePlugin<unknown>({ name: "configuration", setup });
    expect(() =>
      createHost()
        .change()
        .install("configuration", { plugin, configuration: Promise.resolve(1) }),
    ).toThrow("configuration must be a plain record");
    expect(setup).not.toHaveBeenCalled();
  });

  it("awaits validation while rejecting a Promise as the validated value", async () => {
    const failure = await validateWith(
      schemaReturning(Promise.resolve({ value: Promise.resolve(1) })),
      "input",
    );
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toMatchObject({ message: "configuration must be a plain record" });
  });

  it("treats an explicitly empty issue list as a rejection, not a success", async () => {
    const failure = await validateWith(schemaReturning({ issues: [] }), 1);

    expect(failure).toBeInstanceOf(ConfigurationValidationError);
    expect(failure).toMatchObject({ code: "CONFIGURATION_INVALID", issues: [] });
  });

  it.each([false, true])(
    "honors inherited Standard Schema issues before a competing value (async: %s)",
    async (asynchronous) => {
      const issues = vi.fn<() => ReadonlyArray<StandardSchemaV1.Issue>>(() => [
        { message: "Configuration must be rejected" },
      ]);
      class RejectedResult implements StandardSchemaV1.FailureResult {
        readonly value = 7;
        get issues() {
          return issues();
        }
      }
      const result = new RejectedResult();
      const schema: StandardSchemaV1<unknown, number> = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: () => (asynchronous ? Promise.resolve(result) : result),
        },
      };
      const setup = vi.fn<() => void>();
      const host = createHost();
      const initial = host.change();
      initial.install("configuration", {
        plugin: definePlugin({ name: "configuration", configuration: schema, setup }),
      });
      try {
        await expect(host.plan(initial)).rejects.toMatchObject({
          code: "CONFIGURATION_INVALID",
          issues: [{ message: "Configuration must be rejected" }],
        });
        expect(setup).not.toHaveBeenCalled();
        expect(issues).toHaveBeenCalledOnce();
      } finally {
        await host.stop();
      }
    },
  );

  it.each([7, undefined])("captures inherited success members once (value: %s)", async (value) => {
    const readValue = vi.fn<() => number | undefined>(() => value);
    const readIssues = vi.fn<() => undefined>(() => undefined);
    class AcceptedResult implements StandardSchemaV1.SuccessResult<number | undefined> {
      get value() {
        return readValue();
      }
      get issues() {
        return readIssues();
      }
    }
    const schema: StandardSchemaV1<unknown, number | undefined> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => new AcceptedResult(),
      },
    };
    const received: unknown[] = [];
    const host = createHost();
    const initial = host.change();
    initial.install("configuration", {
      plugin: definePlugin({
        name: "configuration",
        configuration: schema,
        setup(_context, configuration) {
          received.push(configuration);
        },
      }),
    });
    await host.apply(await host.plan(initial));
    try {
      await host.start();
      expect(received).toEqual([value]);
      expect(readIssues).toHaveBeenCalledOnce();
      expect(readValue).toHaveBeenCalledOnce();
    } finally {
      await host.stop();
    }
  });

  it.each(["issues", "value"])("propagates a result's failing %s accessor once", async (field) => {
    const failure = new Error("Validation result is unreadable");
    const read = vi.fn<() => never>(() => {
      throw failure;
    });
    const result: unknown = Object.create(Object.defineProperty({}, field, { get: read }));
    expect(await validateWith(schemaReturning(result), undefined)).toBe(failure);
    expect(read).toHaveBeenCalledOnce();
  });

  it("accepts a callable result without invoking it as configuration or validation", async () => {
    const callable = vi.fn<() => void>();
    const result = Object.assign(callable, { value: 7 });
    const schema: StandardSchemaV1<unknown, number> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => result,
      },
    };
    const received: unknown[] = [];
    const host = createHost();
    const initial = host.change();
    initial.install("configuration", {
      plugin: definePlugin({
        name: "configuration",
        configuration: schema,
        setup(_context, configuration) {
          received.push(configuration);
        },
      }),
    });
    await host.apply(await host.plan(initial));
    try {
      await host.start();
      expect(received).toEqual([7]);
      expect(callable).not.toHaveBeenCalled();
    } finally {
      await host.stop();
    }
  });

  it("passes the resolved value through rather than the caller's input", async () => {
    let received: unknown;
    const plugin = definePlugin({
      name: "test.configuration-transform",
      configuration: schemaReturning({ value: { port: 8080 } }),
      setup: (_context, configuration) => {
        received = configuration;
      },
    });
    const host = createHost();
    const initial = host.change();
    initial.install("configuration", { plugin, configuration: { port: "8080" } });
    await host.apply(await host.plan(initial));
    await host.start();

    expect(received).toEqual({ port: 8080 });
    await host.stop();
  });

  it("copies validation issues so a retained error cannot be edited afterwards", () => {
    const issues = [{ message: "port is required", path: ["port"] }];
    const error = new ConfigurationValidationError(issues);

    issues[0] = { message: "rewritten", path: [] };

    expect(error.issues).toEqual([{ message: "port is required", path: ["port"] }]);
    expect(Object.isFrozen(error.issues)).toBe(true);
    expect(error.message).toContain("port is required");
  });
});
