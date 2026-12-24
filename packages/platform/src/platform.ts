import { computed, signal, type Readable } from '@dougongjs/reactive';
import {
  capturePlugin,
  DougongError,
  install,
  remove,
  replace,
  waitForResult,
  type AnyPlugin,
  type Edit,
  type Failure,
  type Host,
} from 'dougong';
import {
  allowPermissions,
  isArtifactOrigin,
  type Artifact,
  type ArtifactInput,
  type ArtifactOrigin,
  type Authorizer,
  type Loader,
} from './artifact.js';
import {
  captureDelivery,
  previewDelivery,
  type CapturedDelivery,
  type Delivery,
  type DeliveryChange,
  type DeliveryPreview,
} from './delivery.js';
import { defineManifest, isInRange } from './manifest.js';

export interface PlatformOptions<Reference> {
  /** Begins the ids of its Installations: `id/name`. */
  readonly id: string;
  readonly host: Pick<Host, 'plan' | 'apply' | 'diagnostics'>;
  /** The version of the API that the application offers to Plugins. */
  readonly apiVersion: string;
  readonly load: Loader<Reference>;
  /** Without it, every Artifact that needs a permission is refused. */
  readonly authorize?: Authorizer<Reference>;
  /** Returns the configuration of a Plugin that is about to be installed or updated. */
  readonly configure?: (artifact: Artifact<Reference>) => unknown;
}

export interface Platform<Reference = unknown> {
  /** Chooses the builds that deliveries install from now on, one for each name. */
  readonly select: (...artifacts: ReadonlyArray<ArtifactInput<Reference>>) => void;
  readonly deselect: (...names: readonly string[]) => void;
  readonly preview: (delivery: Delivery) => DeliveryPreview<Reference>;
  /**
   * Authorizes and loads what is missing and commits all changes together. Several deliveries load
   * at the same time and commit one by one, in the order in which they have loaded. If their order
   * matters, wait for one before you start the next.
   */
  readonly deliver: (delivery: Delivery, signal?: AbortSignal) => Promise<void>;
  readonly diagnostics: Readable<ReadonlyArray<PluginSnapshot<Reference>>>;
}

export interface PluginSnapshot<Reference = unknown> {
  readonly name: string;
  readonly installation: string;
  readonly selected: Artifact<Reference> | undefined;
  readonly installed: ArtifactOrigin | undefined;
}

class ArtifactPlatform<Reference> implements Platform<Reference> {
  readonly diagnostics: Readable<ReadonlyArray<PluginSnapshot<Reference>>>;
  readonly #options: Required<PlatformOptions<Reference>>;
  readonly #selected: () => ReadonlyMap<string, Artifact<Reference>>;
  readonly #setSelected: (selected: ReadonlyMap<string, Artifact<Reference>>) => void;
  readonly #plugins = new WeakMap<Artifact<Reference>, Promise<AnyPlugin>>();
  #deliveriesEnded: Promise<void> = Promise.resolve();

  constructor(options: PlatformOptions<Reference>) {
    const { id, host, apiVersion, load } = options;
    const { authorize = allowPermissions(), configure = () => undefined } = options;
    this.#options = {
      id,
      host,
      apiVersion,
      load: load.bind(options),
      authorize: authorize.bind(options),
      configure: configure.bind(options),
    };
    [, this.#setSelected, this.#selected] = signal<ReadonlyMap<string, Artifact<Reference>>>(
      new Map(),
    );
    this.diagnostics = computed(() => this.#describe());
  }

  readonly select = (...artifacts: ReadonlyArray<ArtifactInput<Reference>>) => {
    const { apiVersion } = this.#options;
    const chosen = new Map<string, Artifact<Reference>>();
    for (const { revision, manifest: input, reference } of artifacts) {
      const manifest = defineManifest(input);
      const { name } = manifest;
      if (chosen.has(name)) throw new TypeError(`'${name}' is selected twice in one call`);
      if (typeof revision !== 'string')
        throw new TypeError(`The revision of '${name}' is not a string`);
      if (!isInRange(apiVersion, manifest.apiVersion))
        throw new DougongError(
          'API_INCOMPATIBLE',
          `'${name}' needs API ${manifest.apiVersion}, but this is ${apiVersion}`,
        );
      chosen.set(name, Object.freeze({ revision, manifest, reference }));
    }
    this.#setSelected(new Map([...this.#selected(), ...chosen]));
  };

  readonly deselect = (...names: readonly string[]) => {
    const selected = new Map(this.#selected());
    for (const name of names) selected.delete(name);
    this.#setSelected(selected);
  };

  readonly preview = (delivery: Delivery) => this.#preview(captureDelivery(delivery));

  readonly deliver = async (delivery: Delivery, signal = new AbortController().signal) => {
    const wanted = captureDelivery(delivery);
    const changes = this.#resolve(wanted);
    if (!changes.length) return;
    await this.#load(changes, signal);
    const earlier = this.#deliveriesEnded;
    const commit = waitForResult(signal, () => earlier).then(() => this.#commit(wanted, signal));
    this.#deliveriesEnded = Promise.allSettled([earlier, commit]).then(() => {});
    await commit;
  };

  async #commit(wanted: CapturedDelivery, signal: AbortSignal) {
    const changes = this.#resolve(wanted);
    if (!changes.length) return;
    const plugins = await this.#load(changes, signal);
    const edits = changes.map((change) => this.#edit(change, plugins));
    const { host } = this.#options;
    await host.apply(await host.plan(edits, signal), signal);
  }

  #preview(wanted: CapturedDelivery) {
    return previewDelivery(wanted, this.#selected(), this.#installed());
  }

  #resolve(wanted: CapturedDelivery) {
    const { changes, problems } = this.#preview(wanted);
    if (!problems.length) return changes;
    const messages = problems.map(({ name, dependency, range, version = 'none' }) => {
      return `'${name}' needs '${dependency}' ${range} and would find ${version}`;
    });
    throw new DougongError('DEPENDENCY_UNSATISFIED', messages.join('; '), {
      details: { installations: problems.map(({ name }) => this.#installationId(name)) },
    });
  }

  async #load(changes: ReadonlyArray<DeliveryChange<Reference>>, signal: AbortSignal) {
    const plugins = new Map<string, AnyPlugin>();
    const failures: Failure[] = [];
    await waitForResult(signal, () =>
      Promise.all(
        changes.map(async (change) => {
          if (change.kind === 'removed') return;
          try {
            plugins.set(change.name, await this.#pluginOf(change.artifact));
          } catch (error) {
            failures.push({ installation: this.#installationId(change.name), error });
          }
        }),
      ),
    );
    if (failures.length) throw artifactsUnavailable(failures);
    return plugins;
  }

  #pluginOf(artifact: Artifact<Reference>): Promise<AnyPlugin> {
    const known = this.#plugins.get(artifact);
    if (known) return known;
    const { authorize, load } = this.#options;
    const plugin = Promise.resolve(artifact)
      .then(authorize)
      .then(() => load(artifact.reference))
      .then(capturePlugin);
    this.#plugins.set(artifact, plugin);
    plugin.catch(() => this.#plugins.delete(artifact));
    return plugin;
  }

  #edit(change: DeliveryChange<Reference>, plugins: ReadonlyMap<string, AnyPlugin>): Edit {
    const id = this.#installationId(change.name);
    if (change.kind === 'removed') return remove(id);
    const { artifact } = change;
    const { revision, manifest } = artifact;
    const declaration = {
      plugin: plugins.get(change.name)!,
      origin: { revision, manifest } satisfies ArtifactOrigin,
      configuration: this.#options.configure(artifact),
    };
    return change.kind === 'installed' ? install(id, declaration) : replace(id, declaration);
  }

  #installed(): ReadonlyMap<string, ArtifactOrigin> {
    const installed = new Map<string, ArtifactOrigin>();
    for (const { id, origin } of this.#options.host.diagnostics.get().installations)
      if (isArtifactOrigin(origin) && id === this.#installationId(origin.manifest.name))
        installed.set(origin.manifest.name, origin);
    return installed;
  }

  #installationId(name: string) {
    return `${this.#options.id}/${name}`;
  }

  #describe(): ReadonlyArray<PluginSnapshot<Reference>> {
    const selected = this.#selected();
    const installed = this.#installed();
    const names = new Set([...selected.keys(), ...installed.keys()]);
    return Object.freeze(
      Array.from(names, (name) =>
        Object.freeze({
          name,
          installation: this.#installationId(name),
          selected: selected.get(name),
          installed: installed.get(name),
        }),
      ),
    );
  }
}

export function createPlatform<Reference>(
  options: PlatformOptions<Reference>,
): Platform<Reference> {
  return new ArtifactPlatform(options);
}

function artifactsUnavailable(failures: readonly Failure[]) {
  const installations = failures.map(({ installation }) => installation);
  const errors = failures.map(({ error }) => error);
  const message = `Not authorized or not loaded: ${installations.join(', ')}`;
  return new DougongError('ARTIFACT_UNAVAILABLE', message, {
    cause: errors.length === 1 ? errors[0] : new AggregateError(errors, message),
    details: { failures, installations },
  });
}
