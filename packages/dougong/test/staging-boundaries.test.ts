import { expect, it, vi } from "vitest";
import { createHost, definePlugin, service, type Plan, type ChildLifetime } from "../src";

it.each(["install", "replace", "configure"])(
  "refuses %s staging when input normalization has already consumed the draft",
  async (operation) => {
    const original = definePlugin({ name: "staging.declaration", setup() {} });
    const host = createHost();
    const initial = host.change();
    initial.install("owner", { plugin: original });
    await host.apply(await host.plan(initial));
    const installation = host.installation("owner")!;
    await host.start();
    const change = host.change();
    let planning: Promise<Plan> | undefined;
    const consumeDraft = () => {
      planning ??= host.plan(change);
    };
    expect(() => {
      if (operation === "install") {
        change.install("late", {
          get plugin() {
            consumeDraft();
            return original;
          },
        });
      } else if (operation === "configure") {
        change.configure(installation, {
          get value() {
            consumeDraft();
            return "late";
          },
        });
      } else {
        change.replace(installation, {
          get plugin() {
            consumeDraft();
            return original;
          },
        });
      }
    }).toThrow("planned");
    const plan = await planning!;
    expect(plan.report.operations).toEqual([]);
    await host.apply(plan);
    expect(host.diagnostics.get().installations).toHaveLength(1);
    expect(installation.status).toBe("running");
    await expect(host.plan(change)).rejects.toMatchObject({ code: "CHANGE_CONSUMED" });
    await host.stop();
  },
);

it("keeps Instance lifetime termination in the Engine while a plugin can retire its child", async () => {
  const value = service<number>("staging/owned-service");
  const release = vi.fn<() => void>();
  let child!: ChildLifetime;
  const host = createHost();
  const initial = host.change();
  initial.install("provider", {
    plugin: definePlugin({
      name: "provider",
      provides: { value },
      setup({ lifetime }) {
        expect(Symbol.asyncDispose in lifetime).toBe(false);
        lifetime.defer(release);
        child = lifetime.child("request");
        return { value: 1 };
      },
    }),
  });
  await host.apply(await host.plan(initial));
  await host.start();
  await child[Symbol.asyncDispose]();
  expect(release).not.toHaveBeenCalled();
  expect(await host.use(value, (current) => current)).toBe(1);
  await host.stop();
  expect(release).toHaveBeenCalledOnce();
});
