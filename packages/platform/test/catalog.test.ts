import { describe, expect, it, vi } from "vitest";
import { createHost, definePlugin, type ConfigurationValue } from "dougong";
import { createPlatform, memoryLoader } from "../src";
import { add, emptyPlugin, fixture, select, VALUE, valuePlugin } from "./fixtures";

describe("Catalog and selection ownership", () => {
  it("keeps availability, selection and committed origin distinct", async () => {
    const plugin = valuePlugin("sample", 1);
    const { host, platform } = fixture([["one", plugin]]);
    const artifact = add(platform, "sample", "one");
    expect(platform.catalog.get("sample", "1.0.0")).toBe(artifact);
    expect(platform.diagnostics.get().registrations).toEqual({});
    const [registration] = await platform.select([artifact]);
    expect(registration.selectedArtifact).toBe(artifact);
    expect(registration.snapshot?.selectionRevision).toBe(1);
    expect(registration.snapshot?.activeOrigin).toBeUndefined();
    expect(host.installation(registration.id)).toBeUndefined();
    await host.start();
    await platform.activate([registration]);
    expect(registration.snapshot?.status).toBe("installed");
    expect(registration.snapshot?.activeOrigin?.revision).toBe("1.0.0");
    platform.catalog.remove(artifact);
    expect(platform.catalog.get("sample", "1.0.0")).toBeUndefined();
    expect(registration.selectedArtifact).toBe(artifact);
    expect(registration.snapshot?.activeOrigin?.manifest.version).toBe("1.0.0");
    expect(await host.use(VALUE, (value) => value.value)).toBe(1);
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it("uses Platform admission for Catalog writes even if capture starts disposal", async () => {
    const { platform } = fixture();
    const { add, get, list, remove } = platform.catalog;
    const input = {
      manifest: { name: "sample", version: "1.0.0" },
      revision: "one",
      reference: "module",
    };
    const first = add(input);
    const unavailable = expect.objectContaining({ code: "PLATFORM_UNAVAILABLE" });
    let disposal!: Promise<void>;
    const permissions = ["read"];
    Object.defineProperty(permissions, 0, {
      get() {
        disposal = platform[Symbol.asyncDispose]();
        return "read";
      },
    });
    expect(() =>
      add({ ...input, revision: "two", manifest: { ...input.manifest, permissions } }),
    ).toThrow(unavailable);
    expect(platform.status).toBe("disposing");
    expect(() => remove(first)).toThrow(unavailable);
    expect(() => add({ ...input, revision: "three" })).toThrow(unavailable);
    expect(get("sample", "one")).toBe(first);
    expect(list()).toEqual([first]);
    await disposal;
    expect(list()).toEqual([]);
    expect(() => remove(first)).toThrow(unavailable);
  });

  it("does not reuse a removed Artifact revision for different bytes", () => {
    const { platform } = fixture();
    const artifact = add(platform, "sample", "one");
    platform.catalog.remove(artifact);
    expect(() => add(platform, "sample", "different")).toThrow(
      expect.objectContaining({ code: "ARTIFACT_DUPLICATE" }),
    );
    expect(platform.catalog.list()).toEqual([]);
  });

  it("rejects foreign and forged Catalog handles", async () => {
    const first = fixture().platform;
    const second = fixture().platform;
    const artifact = add(first, "sample", "one");
    await expect(second.select([artifact])).rejects.toThrow(
      expect.objectContaining({ code: "ARTIFACT_UNAVAILABLE" }),
    );
    await expect(first.select([{ ...artifact } as never])).rejects.toThrow(
      expect.objectContaining({ code: "ARTIFACT_UNAVAILABLE" }),
    );
    expect(() => second.catalog.remove(artifact)).toThrow(
      expect.objectContaining({ code: "ARTIFACT_UNAVAILABLE" }),
    );
    await first[Symbol.asyncDispose]();
    await second[Symbol.asyncDispose]();
  });

  it("rejects unowned artifacts without evaluating their properties", async () => {
    const { platform } = fixture();
    const getter = vi.fn<() => never>(() => {
      throw new Error("must not run");
    });
    const forged = {
      get origin() {
        return getter();
      },
    };
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    for (const artifact of [forged, revoked.proxy, undefined]) {
      await expect(platform.select([artifact as never])).rejects.toThrow(
        expect.objectContaining({ code: "ARTIFACT_UNAVAILABLE" }),
      );
    }
    expect(getter).not.toHaveBeenCalled();
    await platform[Symbol.asyncDispose]();
  });

  it("rejects an obsolete configuration key before reserving the revision", () => {
    const { platform } = fixture();
    const declaration = {
      revision: "one",
      manifest: { name: "reader", version: "1.0.0" },
      reference: "reader-module",
    };
    const obsolete = { ...declaration, config: { limit: 1 } };
    expect(() => platform.catalog.add(obsolete)).toThrow("unknown field 'config'");
    const artifact = platform.catalog.add({ ...declaration, configuration: { limit: 2 } });
    expect(artifact.configuration).toEqual({ limit: 2 });
  });

  it("owns configuration data before any lazy loading begins", async () => {
    let received: unknown;
    const plugin = definePlugin({
      name: "configuration",
      configuration: {
        "~standard": {
          version: 1 as const,
          vendor: "test",
          validate: (value: unknown) => ({ value }),
        },
      },
      setup(_context, configuration) {
        received = configuration;
      },
    });
    const { host, platform } = fixture([["configuration", plugin]]);
    const configuration = { nested: { count: 1 } };
    const artifact = add(platform, "configuration", "configuration", "1.0.0", { configuration });
    configuration.nested.count = 8;
    const [registration] = await platform.select([artifact]);
    await host.start();
    await platform.activate([registration]);
    expect(received).toEqual({ nested: { count: 1 } });
    expect(Object.isFrozen(artifact.configuration)).toBe(true);
    await platform[Symbol.asyncDispose]();
    await host.stop();
  });

  it.each([Promise.resolve(1), new Date(), () => 1, new Map()])(
    "rejects configuration outside the shared data protocol",
    (configuration) => {
      const { platform } = fixture();
      expect(() =>
        add(platform, "configuration", "configuration", "1.0.0", { configuration }),
      ).toThrow(TypeError);
    },
  );

  it("advances only selectionRevision when a new target is chosen", async () => {
    const { host, platform } = fixture();
    const one = add(platform, "sample", "one");
    const two = add(platform, "sample", "two", "2.0.0");
    const [registration] = await platform.select([one]);
    const registrations = platform.registrations();
    const coreRevision = host.stateRevision;
    expect((await platform.select([one]))[0]).toBe(registration);
    expect(registration.snapshot?.selectionRevision).toBe(1);
    expect((await platform.select([two]))[0]).toBe(registration);
    expect(registration.snapshot?.selectionRevision).toBe(2);
    expect(platform.registrations()).toBe(registrations);
    expect(registrations[0]!.selectedArtifact).toBe(two);
    expect(registration.selectedArtifact).toBe(two);
    expect(host.stateRevision).toBe(coreRevision);
    await platform[Symbol.asyncDispose]();
  });

  it("serializes registration names as own fields and preserves previous snapshots", async () => {
    const { platform } = fixture();
    try {
      const names = ["__proto__", "constructor", "10", "2"];
      const artifacts = names.map((name) => add(platform, name, name));
      const registrations = await platform.select(artifacts);
      const before = platform.diagnostics.get();
      expect(Object.getPrototypeOf(before.registrations)).toBeNull();
      expect(Object.isFrozen(before.registrations)).toBe(true);
      const restored = JSON.parse(JSON.stringify(before));
      for (const name of names) expect(restored.registrations[name].name).toBe(name);
      expect(platform.catalog.list()).toEqual(artifacts);
      await platform.activate([], { remove: [registrations[0]!] });
      expect(platform.diagnostics.get().registrations["__proto__"]).toBeUndefined();
      expect(before.registrations["__proto__"]?.name).toBe("__proto__");
    } finally {
      await platform[Symbol.asyncDispose]();
    }
  });

  it("lists live revisions in addition order and preserves snapshots across withdrawal", async () => {
    const { platform } = fixture();
    const { list, remove } = platform.catalog;
    const first = add(platform, "sample", "first");
    const other = add(platform, "other", "second");
    const before = list();
    const latest = add(platform, "sample", "third", "2.0.0");
    const snapshot = list();
    expect(before).toEqual([first, other]);
    expect(snapshot).toEqual([first, other, latest]);
    expect(list()).toBe(snapshot);
    expect(Object.isFrozen(snapshot)).toBe(true);
    remove(first);
    const remaining = list();
    expect(remaining).toEqual([other, latest]);
    expect(snapshot).toEqual([first, other, latest]);
    expect(() => remove(first)).toThrow(expect.objectContaining({ code: "ARTIFACT_UNAVAILABLE" }));
    expect(list()).toBe(remaining);
    remove(other);
    remove(latest);
    const empty = list();
    await platform[Symbol.asyncDispose]();
    expect(list()).toBe(empty);
  });

  it("keeps manifests compatible with concrete application API and prerelease versions", () => {
    const platform = createPlatform({
      id: "prerelease",
      host: createHost(),
      apiVersion: "1.2.3-beta.1",
      load: memoryLoader([]),
    });
    expect(() => add(platform, "sample", "one")).toThrow(
      expect.objectContaining({ code: "API_INCOMPATIBLE" }),
    );
    expect(
      add(platform, "sample", "one", "1.0.0", {
        manifest: { name: "sample", version: "1.0.0", apiVersion: ">=1.2.3-beta.0 <2" },
      }).origin.revision,
    ).toBe("1.0.0");
  });

  it("distinguishes stopped installations from running generations", async () => {
    const { host, platform } = fixture([["sample", emptyPlugin("sample")]]);
    const registration = await select(platform, "sample", "sample");
    await platform.activate([registration]);
    expect(registration.snapshot?.status).toBe("installed");
    expect(registration.installation?.status).toBe("stopped");
    await host.start();
    expect(registration.installation?.status).toBe("running");
    await host.stop();
    expect(registration.snapshot?.activeOrigin?.revision).toBe("1.0.0");
    await platform[Symbol.asyncDispose]();
  });

  it("does not attribute malformed or foreign Core source metadata to a selected artifact", async () => {
    const { host, platform } = fixture([["sample", emptyPlugin("sample")]]);
    const registration = await select(platform, "sample", "sample");
    await platform.activate([registration]);
    const origins: ReadonlyArray<Readonly<Record<string, ConfigurationValue>>> = [
      {
        kind: "artifact",
        platformId: "other",
        revision: "1.0.0",
        manifest: { name: "sample", version: "1.0.0" },
      },
      { kind: "artifact", platformId: "test", revision: 3, manifest: {} },
      {
        kind: "artifact",
        platformId: "test",
        revision: "1.0.0",
        manifest: { name: "sample", version: "invalid" },
      },
    ];
    for (const origin of origins) {
      const change = host.change();
      change.replace(registration.installation!, { plugin: emptyPlugin("sample"), origin });
      await host.apply(await host.plan(change));
      expect(registration.snapshot?.activeOrigin).toBeUndefined();
      expect(registration.snapshot?.status).toBe("selected");
      expect(platform.diagnostics.get().registrations.sample?.activeOrigin).toBeUndefined();
    }
    await platform[Symbol.asyncDispose]();
  });

  it.each([undefined, "", " whitespace", "whitespace "])(
    "requires an explicit stable revision %j",
    (revision) => {
      const { platform } = fixture();
      expect(() =>
        platform.catalog.add({
          revision,
          manifest: { name: "sample", version: "1.0.0" },
          reference: "one",
        } as never),
      ).toThrow("revision");
    },
  );

  it("rejects absent references and malformed Artifact records", () => {
    const { platform } = fixture();
    expect(() =>
      platform.catalog.add({
        revision: "one",
        manifest: { name: "sample", version: "1.0.0" },
      } as never),
    ).toThrow("reference");
    expect(() => platform.catalog.add(null as never)).toThrow(TypeError);
    expect(() => add(platform, "sample", "one", "1.0.0", { unknown: true } as never)).toThrow(
      "unknown",
    );
  });
});
