import { expect, it, vi } from "vitest";
import { createHost, definePlugin, type Host, type LifetimeContext } from "../src/index";

async function startedLifetime(report: (error: unknown) => void = () => undefined) {
  let lifetime!: LifetimeContext;
  const host: Host = createHost({ onError: report });
  const initial = host.change();
  initial.install(
    definePlugin({
      name: "owned-work.runner",
      setup(context) {
        lifetime = context.lifetime;
      },
    }),
    { id: "runner" },
  );
  await host.apply(await host.plan(initial));
  await host.start();
  return { host, lifetime };
}

function untilAborted(observe: (signal: AbortSignal) => void) {
  return (signal: AbortSignal) =>
    new Promise<void>((_, reject) => {
      observe(signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

it("runs owned work whose failure belongs to the caller, not the Host reporter", async () => {
  const report = vi.fn<(error: unknown) => void>();
  const failure = new Error("owned work failed");
  const { host, lifetime } = await startedLifetime(report);
  await expect(lifetime.run(() => Promise.reject(failure))).rejects.toBe(failure);
  await expect(lifetime.run(() => 42)).resolves.toEqual(42);

  let observed: AbortSignal | undefined;
  const pending = lifetime.run(untilAborted((signal) => (observed = signal)));
  void pending.catch(() => undefined);
  await vi.waitFor(() => expect(observed).toBeDefined());
  await host.stop();
  expect(observed!.aborted).toBe(true);
  await expect(pending).rejects.toBe(observed!.reason);
  expect(report).not.toHaveBeenCalled();
});

it("cancels only the work whose caller signal aborts", async () => {
  const { host, lifetime } = await startedLifetime();
  const caller = new AbortController();
  caller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
  let observed: AbortSignal | undefined;
  const pending = lifetime.run(
    untilAborted((signal) => (observed = signal)),
    caller.signal,
  );
  await vi.waitFor(() => expect(observed).toBeDefined());
  const reason = new Error("caller no longer needs the result");
  caller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(lifetime.signal.aborted).toBe(false);
  await expect(lifetime.run(() => "still open")).resolves.toEqual("still open");
  await host.stop();
});

it("rejects instead of starting work for an aborted caller or a closed owner", async () => {
  const { host, lifetime } = await startedLifetime();
  const task = vi.fn<() => void>();
  const reason = new Error("already cancelled");
  await expect(lifetime.run(task, AbortSignal.abort(reason))).rejects.toBe(reason);
  await host.stop();
  await expect(lifetime.run(task)).rejects.toMatchObject({ code: "LIFETIME_DISPOSED" });
  expect(task).not.toHaveBeenCalled();
});
