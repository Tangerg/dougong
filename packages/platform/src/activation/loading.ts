import type { AnyPlugin } from "dougong";
import { capturePluginDeclaration, onAbort } from "dougong/advanced";
import type { Authorizer } from "../admission/permissions.js";
import type { Artifact } from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import {
  artifactIdentityCode,
  moduleLoadFailedCode,
  moduleInvalidCode,
  platformUnavailableCode,
} from "../errors/error-codes.js";
import type { Loader } from "../loaders/loader.js";
import { authorizeArtifact } from "./authorization.js";
import { callAdapter } from "./call-adapter.js";

interface LoadingPorts<Reference> {
  readonly load: Loader<Reference>["load"];
  readonly authorize: Authorizer["authorize"];
}

export class LoadedModules<Reference> {
  #state:
    | (LoadingPorts<Reference> & {
        readonly loads: WeakMap<Artifact<Reference>, SharedLoad>;
      })
    | undefined;

  constructor(ports: LoadingPorts<Reference>) {
    this.#state = { ...ports, loads: new WeakMap() };
  }

  load(artifact: Artifact<Reference>, signal: AbortSignal) {
    signal.throwIfAborted();
    const { loads } = this.#ports();
    let operation = loads.get(artifact);
    if (!operation || operation.cancelled) {
      operation = new SharedLoad((loadSignal) => this.#load(artifact, loadSignal));
      loads.set(artifact, operation);
      const current = operation;
      void operation.result.then(undefined, () => {
        if (loads.get(artifact) === current) loads.delete(artifact);
      });
    }
    return operation.wait(signal);
  }

  #ports() {
    if (!this.#state) throw new PlatformError(platformUnavailableCode, "Module loading is closed");
    return this.#state;
  }

  async #load(artifact: Artifact<Reference>, signal: AbortSignal) {
    await authorizeArtifact(this.#ports().authorize, artifact, "load", signal);
    signal.throwIfAborted();
    return loadPlugin(this.#ports().load, artifact, signal);
  }

  close() {
    // Activation waiters have settled; their last departure cancels any unfinished load.
    this.#state = undefined;
  }
}

async function loadPlugin<Reference>(
  load: Loader<Reference>["load"],
  artifact: Artifact<Reference>,
  signal: AbortSignal,
): Promise<AnyPlugin> {
  let loaded: unknown;
  try {
    loaded = await callAdapter((loadSignal) => load(artifact.reference, loadSignal), signal);
  } catch (error) {
    signal.throwIfAborted();
    throw new PlatformError(
      moduleLoadFailedCode,
      `Failed to load Artifact '${artifact.manifest.name}'`,
      { cause: error },
    );
  }
  signal.throwIfAborted();
  let plugin: AnyPlugin;
  try {
    if (!loaded || (typeof loaded !== "object" && typeof loaded !== "function")) {
      throw new TypeError("Loader must return a module object");
    }
    const descriptor = Object.getOwnPropertyDescriptor(loaded, "default");
    if (!descriptor || !("value" in descriptor))
      throw new TypeError("Module must default-export a Plugin");
    plugin = capturePluginDeclaration(descriptor.value);
  } catch (error) {
    throw new PlatformError(
      moduleInvalidCode,
      `Artifact '${artifact.manifest.name}' does not default-export a valid Plugin`,
      { cause: error },
    );
  }
  if (plugin.name !== artifact.manifest.name) {
    throw new PlatformError(
      artifactIdentityCode,
      `Artifact '${artifact.manifest.name}' loaded Plugin '${plugin.name}'`,
    );
  }
  return plugin;
}

interface LoadWaiter {
  resolve: (value: AnyPlugin) => void;
  reject: (reason: unknown) => void;
}

type LoadState =
  | { readonly controller: AbortController; readonly waiters: Set<LoadWaiter> }
  | "settled"
  | "cancelled";

class SharedLoad {
  #state: LoadState;
  readonly result: Promise<AnyPlugin>;

  constructor(run: (signal: AbortSignal) => Promise<AnyPlugin>) {
    const controller = new AbortController();
    this.#state = { controller, waiters: new Set() };
    this.result = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal);
    });
    // One reaction per load; a cancelled waiter detaches even when external work never settles.
    void this.result.then(
      (value) => this.#settle((waiter) => waiter.resolve(value)),
      (error) => this.#settle((waiter) => waiter.reject(error)),
    );
  }

  get cancelled() {
    return this.#state === "cancelled";
  }

  wait(signal: AbortSignal): Promise<AnyPlugin> {
    signal.throwIfAborted();
    const state = this.#state;
    if (state === "settled") return this.result;
    if (state === "cancelled") throw new TypeError("Cannot join a cancelled module load");
    const { promise, resolve, reject } = Promise.withResolvers<AnyPlugin>();
    const waiter = { resolve, reject };
    state.waiters.add(waiter);
    const detach = onAbort(signal, (reason) => {
      if (!state.waiters.delete(waiter)) return;
      if (!state.waiters.size) {
        this.#state = "cancelled";
        state.controller.abort();
      }
      reject(reason);
    });
    return promise.finally(detach);
  }

  #settle(complete: (waiter: LoadWaiter) => void) {
    const state = this.#state;
    if (typeof state === "string") return;
    this.#state = "settled";
    for (const waiter of state.waiters) complete(waiter);
    state.waiters.clear();
  }
}
