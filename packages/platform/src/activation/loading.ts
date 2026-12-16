import {
  createCancellation,
  disposeSymbol,
  type AnyPlugin,
  type CancellationSignal,
  type CancellationSource,
} from "dougong";
import { capturePluginDeclaration, waitForResult } from "dougong/advanced";
import type { Authorizer } from "../admission/permissions.js";
import type { Artifact } from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import {
  artifactIdentityCode,
  moduleLoadFailedCode,
  moduleInvalidCode,
} from "../errors/error-codes.js";
import type { Loader } from "../loaders/loader.js";
import { authorizeArtifact } from "./authorization.js";

interface PendingLoad {
  readonly controller: CancellationSource;
  readonly waiters: Set<PromiseWithResolvers<AnyPlugin>>;
}

// Only callers of the same Selection share admission and a successful declaration.
// An Artifact is public metadata and can outlive every selection of that revision.
export function createModuleLoader<Reference>(artifact: Artifact<Reference>) {
  let current: PendingLoad | { readonly plugin: AnyPlugin } | undefined;

  return (load: Loader<Reference>, authorize: Authorizer, signal: CancellationSignal) => {
    signal.throwIfAborted();
    if (current && "plugin" in current) return Promise.resolve(current.plugin);

    const pending: PendingLoad = current ?? {
      controller: createCancellation(),
      waiters: new Set(),
    };
    const waiter = Promise.withResolvers<AnyPlugin>();
    pending.waiters.add(waiter);
    const subscription = signal.onAbort((reason) => {
      if (current !== pending) return;
      pending.waiters.delete(waiter);
      if (!pending.waiters.size) {
        current = undefined;
        pending.controller.abort();
      }
      waiter.reject(reason);
    });

    // Attach the first waiter before calling application code, which can cancel synchronously.
    if (!current) {
      current = pending;
      void loadPlugin(load, authorize, artifact, pending.controller.signal).then(
        (plugin) => {
          if (current !== pending) return;
          current = { plugin };
          for (const waiter of pending.waiters) waiter.resolve(plugin);
        },
        (error) => {
          if (current !== pending) return;
          current = undefined;
          for (const waiter of pending.waiters) waiter.reject(error);
        },
      );
    }
    return waiter.promise.finally(() => subscription[disposeSymbol]());
  };
}

async function loadPlugin<Reference>(
  load: Loader<Reference>,
  authorize: Authorizer,
  artifact: Artifact<Reference>,
  signal: CancellationSignal,
): Promise<AnyPlugin> {
  await authorizeArtifact(authorize, artifact.origin, "load", signal);
  signal.throwIfAborted();
  let loaded: unknown;
  try {
    loaded = await waitForResult(signal, (loadSignal) => load(artifact.reference, loadSignal));
  } catch (error) {
    signal.throwIfAborted();
    throw new PlatformError(
      moduleLoadFailedCode,
      `Failed to load Artifact '${artifact.origin.manifest.name}'`,
      { cause: error },
    );
  }
  signal.throwIfAborted();
  let plugin: AnyPlugin;
  try {
    plugin = capturePluginDeclaration(loaded);
  } catch (error) {
    throw new PlatformError(
      moduleInvalidCode,
      `Loader for Artifact '${artifact.origin.manifest.name}' returned an invalid Plugin declaration`,
      { cause: error },
    );
  }
  if (plugin.name !== artifact.origin.manifest.name) {
    throw new PlatformError(
      artifactIdentityCode,
      `Artifact '${artifact.origin.manifest.name}' loaded Plugin '${plugin.name}'`,
    );
  }
  return plugin;
}
