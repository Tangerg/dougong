import { computed, signal, type Readable } from '@dougongjs/reactive';
import satisfies from 'semver/functions/satisfies.js';
import {
  assertPlugin,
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
  previewDelivery,
  type Delivery,
  type DeliveryChange,
  type DeliveryPreview,
} from './delivery.js';
import { defineManifest } from './manifest.js';

export interface PlatformOptions<Reference> {
  // Names the Platform and begins the ids of its Installations: `id/name`.
  readonly id: string;
  readonly host: Pick<Host, 'plan' | 'apply' | 'diagnostics'>;
  // The version of the API that the application offers to Plugins.
  readonly apiVersion: string;
  readonly load: Loader<Reference>;
  // Without it no Artifact may need a permission.
  readonly authorize?: Authorizer<Reference>;
  // Returns the configuration for a Plugin that is about to be installed or updated.
  readonly configure?: (artifact: Artifact<Reference>) => unknown;
}

// Delivers Plugins to a Host. It owns which build of each Plugin is wanted. What is installed is a
// fact of the Host and always read from there.
export interface Platform<Reference = unknown> {
  // Chooses the builds that deliveries install from now on, one for each name.
  readonly select: (...artifacts: ReadonlyArray<ArtifactInput<Reference>>) => void;
  readonly deselect: (...names: readonly string[]) => void;
  readonly preview: (delivery: Delivery) => DeliveryPreview<Reference>;
  // Authorizes and loads what is missing and commits all changes together. Several deliveries load
  // at the same time and commit one by one, in the order in which they have loaded.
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
  readonly #options: PlatformOptions<Reference>;
  readonly #selected: Readable<ReadonlyMap<string, Artifact<Reference>>>;
  readonly #setSelected: (selected: ReadonlyMap<string, Artifact<Reference>>) => void;
  // An Artifact is authorized and loaded once, however many deliveries need it.
  readonly #plugins = new WeakMap<Artifact<Reference>, Promise<AnyPlugin>>();
  // Ends when every delivery so far has ended. It does not keep how, or it would grow with each one.
  #turn: Promise<void> = Promise.resolve();

  constructor(options: PlatformOptions<Reference>) {
    this.#options = { ...options };
    [this.#selected, this.#setSelected] = signal<ReadonlyMap<string, Artifact<Reference>>>(
      new Map(),
    );
    this.diagnostics = computed(() => this.#describe());
  }

  readonly select = (...artifacts: ReadonlyArray<ArtifactInput<Reference>>) => {
    const { apiVersion } = this.#options;
    const selected = new Map(this.#selected.get());
    for (const { revision, manifest: input, reference } of artifacts) {
      const manifest = defineManifest(input);
      const { name } = manifest;
      if (!satisfies(apiVersion, manifest.apiVersion))
        throw new DougongError(
          'API_INCOMPATIBLE',
          `'${name}' needs API ${manifest.apiVersion}, but this is ${apiVersion}`,
        );
      selected.set(name, Object.freeze({ revision, manifest, reference }));
    }
    this.#setSelected(selected);
  };

  readonly deselect = (...names: readonly string[]) => {
    const selected = new Map(this.#selected.get());
    for (const name of names) selected.delete(name);
    this.#setSelected(selected);
  };

  readonly preview = (delivery: Delivery) =>
    previewDelivery(delivery, this.#selected.get(), this.#installed());

  readonly deliver = async (delivery: Delivery, signal = new AbortController().signal) => {
    const changes = this.#resolve(delivery);
    if (!changes.length) return;
    // The caller may reuse its lists before the turn of this delivery has come.
    const wanted = structuredClone(delivery);
    await this.#load(changes, signal);
    // Deliveries begin with independent events, but a Host runs only one command at a time.
    const turn = this.#turn;
    const commit = waitForResult(signal, () => turn).then(() => this.#commit(wanted, signal));
    this.#turn = Promise.allSettled([turn, commit]).then(() => {});
    await commit;
  };

  async #commit(delivery: Delivery, signal: AbortSignal) {
    // Meanwhile others may have selected another Artifact or changed what is installed.
    const changes = this.#resolve(delivery);
    if (!changes.length) return;
    const plugins = await this.#load(changes, signal);
    const edits = changes.map((change) => this.#edit(change, plugins));
    const { host } = this.#options;
    await host.apply(await host.plan(edits, signal), signal);
  }

  #resolve(delivery: Delivery) {
    const { changes, problems } = this.preview(delivery);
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
    const plugin = this.#authorizeAndLoad(artifact);
    this.#plugins.set(artifact, plugin);
    // The next delivery tries again.
    plugin.catch(() => this.#plugins.delete(artifact));
    return plugin;
  }

  async #authorizeAndLoad(artifact: Artifact<Reference>): Promise<AnyPlugin> {
    const { authorize = allowPermissions(), load } = this.#options;
    await authorize(artifact);
    const plugin = await load(artifact.reference);
    assertPlugin(plugin);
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
      configuration: this.#options.configure?.(artifact),
    };
    return change.kind === 'installed' ? install(id, declaration) : replace(id, declaration);
  }

  // By name. The application and other Platforms can have Installations of their own in the Host. One
  // of this Platform has the id that belongs to the name in its origin.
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
    const selected = this.#selected.get();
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
