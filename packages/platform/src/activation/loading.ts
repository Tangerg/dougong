import type { AnyPlugin } from "dougong";
import { capturePluginDeclaration } from "dougong/advanced";
import type { Authorizer } from "../admission/permissions.js";
import { describeArtifact, type Artifact } from "../artifacts/artifact.js";
import { PlatformError } from "../errors/platform-error.js";
import {
  artifactIdentityCode,
  moduleLoadFailedCode,
  moduleInvalidCode,
  platformUnavailableCode,
} from "../errors/error-codes.js";
import type { Loader } from "../loaders/loader.js";
import { Preparation } from "./preparation.js";

interface LoadingPorts<Reference> {
  readonly loader: Loader<Reference>;
  readonly assertPlacement: () => void;
  readonly authorizer: Authorizer;
}

export class LoadedModules<Reference> {
  #state:
    | (LoadingPorts<Reference> & {
        readonly loads: WeakMap<Artifact<Reference>, Preparation<AnyPlugin>>;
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
      operation = Preparation.start((loadSignal) => this.#load(artifact, loadSignal));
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
    signal.throwIfAborted();
    this.#ports().assertPlacement();
    await Preparation.waitFor(
      (admissionSignal) =>
        this.#ports().authorizer.authorize(
          Object.freeze({ artifact: describeArtifact(artifact), operation: "load" }),
          admissionSignal,
        ),
      signal,
    );
    signal.throwIfAborted();
    const ports = this.#ports();
    // An admission decision does not keep the destination Host or Group alive across the await.
    ports.assertPlacement();
    return loadPlugin(ports.loader, artifact, signal);
  }

  close() {
    // Activation waiters have settled; their last departure cancels any unfinished load.
    this.#state = undefined;
  }
}

async function loadPlugin<Reference>(
  loader: Loader<Reference>,
  artifact: Artifact<Reference>,
  signal: AbortSignal,
): Promise<AnyPlugin> {
  let loaded: unknown;
  try {
    loaded = await Preparation.waitFor(
      (loadSignal) => loader.load(artifact.reference, loadSignal),
      signal,
    );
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
