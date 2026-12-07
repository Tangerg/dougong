import { walkDependencies } from "../primitives/walk-dependencies.js";
import { DougongError } from "../errors/dougong-error.js";
import type { Group } from "./declarations.js";
import type {
  GraphDeclaration,
  InstallationRecord,
  ResolvedInstallationDeclaration,
} from "./installation.js";
import { resolvePluginConfiguration } from "./configuration.js";

type ServiceBinding<Provider> = { readonly contract: string } & (
  | { readonly optional: false; readonly provider: Provider }
  | { readonly optional: true; readonly provider: Provider | undefined }
);

type DependencyBinding = { readonly alias: string } & (
  { readonly point: string } | ServiceBinding<InstallationRecord>
);

export type BindingReport = { readonly installation: string } & ServiceBinding<string>;

export type InstallationLayers = ReadonlyArray<ReadonlyArray<InstallationRecord>>;

function isResolved(declaration: GraphDeclaration): declaration is ResolvedInstallationDeclaration {
  return Object.hasOwn(declaration, "configuration");
}

// Immutable candidate graphs preserve the previous declaration versions for rollback.
export class InstallationGraph {
  readonly #declarations = new Map<InstallationRecord, ResolvedInstallationDeclaration>();
  readonly #groupsWithMembers = new Set<Group>();
  readonly byId: ReadonlyMap<string, InstallationRecord>;
  readonly order: ReadonlyArray<InstallationRecord>;
  readonly layers: InstallationLayers;
  readonly providers: ReadonlyMap<string, InstallationRecord>;
  readonly #dependents: ReadonlyMap<InstallationRecord, ReadonlySet<InstallationRecord>>;
  readonly #dependencies: ReadonlyMap<InstallationRecord, ReadonlyArray<DependencyBinding>>;
  #bindingReport: ReadonlyArray<BindingReport> | undefined;
  #positions: ReadonlyMap<InstallationRecord, number> | undefined;

  private constructor(declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>) {
    const providers = collectProviders(declarations);
    const { bindings, dependents } = bindRequirements(declarations, providers);
    const byId = new Map<string, InstallationRecord>();
    for (const record of declarations.keys()) {
      byId.set(record.id, record);
      if (record.group) this.#groupsWithMembers.add(record.group);
    }
    this.byId = byId;
    this.layers = dependencyLayers(bindings);
    this.order = Object.freeze(this.layers.flat());
    this.providers = providers;
    this.#dependents = dependents;
    this.#dependencies = bindings;
  }

  static empty() {
    return new InstallationGraph(new Map());
  }

  get declarations(): ReadonlyMap<InstallationRecord, ResolvedInstallationDeclaration> {
    return this.#declarations;
  }

  static async build(
    declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>,
    validity: AbortSignal,
  ) {
    // Reject invalid bindings before calling any application validator.
    const candidate = new InstallationGraph(declarations);
    for (const [record, declaration] of declarations) {
      if (isResolved(declaration)) {
        candidate.#declarations.set(record, declaration);
        continue;
      }
      const configuration = await resolvePluginConfiguration(
        declaration.plugin.configuration,
        declaration.configurationInput,
        record.id,
        validity,
      );
      candidate.#declarations.set(
        record,
        Object.freeze({ plugin: declaration.plugin, origin: declaration.origin, configuration }),
      );
    }
    return candidate;
  }

  declarationFor(installation: InstallationRecord) {
    const declaration = this.#declarations.get(installation);
    if (!declaration) throw new Error(`Installation '${installation.id}' is not in this graph`);
    return declaration;
  }

  *membersOf(groups: ReadonlySet<Group>) {
    if (!Array.from(groups).some((group) => this.#groupsWithMembers.has(group))) return;
    // A nonempty removal rebuilds the graph and must report members in declaration order.
    for (const record of this.#declarations.keys()) {
      if (record.group && groups.has(record.group)) yield record;
    }
  }

  // Host snapshots list Installations in committed declaration order.
  positionOf(installation: InstallationRecord): number {
    if (!this.#positions) {
      const positions = new Map<InstallationRecord, number>();
      for (const record of this.#declarations.keys()) positions.set(record, positions.size);
      this.#positions = positions;
    }
    return this.#positions.get(installation)!;
  }

  dependenciesFor(installation: InstallationRecord): ReadonlyArray<DependencyBinding> {
    return this.#dependencies.get(installation)!;
  }

  layersFor(affected: ReadonlySet<InstallationRecord>): InstallationLayers {
    if (!affected.size) return [];
    return this.layers
      .map((layer) => layer.filter((record) => affected.has(record)))
      .filter((layer) => layer.length > 0);
  }

  get bindings(): ReadonlyArray<BindingReport> {
    return (this.#bindingReport ??= Object.freeze(
      this.order.flatMap((installation) =>
        this.dependenciesFor(installation).flatMap((binding): BindingReport[] => {
          if ("point" in binding) return [];
          return [
            Object.freeze({
              installation: installation.id,
              contract: binding.contract,
              ...(binding.optional
                ? { optional: true as const, provider: binding.provider?.id }
                : { optional: false as const, provider: binding.provider.id }),
            }),
          ];
        }),
      ),
    ));
  }

  // Use both graphs because replacing a Service affects both its old consumers and its new consumers.
  affectedByTransitionTo(other: InstallationGraph, changed: Iterable<InstallationRecord>) {
    const previous = new Set(changed);
    const next = new Set(previous);
    this.#includeDependents(previous);
    other.#includeDependents(next);
    for (const record of next) previous.add(record);
    return previous;
  }

  #includeDependents(affected: Set<InstallationRecord>) {
    for (const record of affected) {
      for (const dependent of this.#dependents.get(record) ?? []) affected.add(dependent);
    }
  }
}

function collectProviders(declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>) {
  const providers = new Map<string, InstallationRecord>();
  for (const [installation, declaration] of declarations) {
    for (const { id } of declaration.plugin.contracts.provides) {
      const previous = providers.get(id);
      if (previous) {
        throw new DougongError(
          "SERVICE_CONFLICT",
          `Service '${id}' is provided by both '${previous.id}' and '${installation.id}'`,
          {
            details: {
              outcome: "rejected",
              contract: id,
              affectedInstallations: [previous.id, installation.id],
            },
          },
        );
      }
      providers.set(id, installation);
    }
  }
  return providers;
}

function bindRequirements(
  declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>,
  providers: ReadonlyMap<string, InstallationRecord>,
) {
  const bindings = new Map<InstallationRecord, ReadonlyArray<DependencyBinding>>();
  const dependents = new Map<InstallationRecord, Set<InstallationRecord>>();

  for (const [installation, declaration] of declarations) {
    const dependencies: DependencyBinding[] = [];
    for (const requirement of declaration.plugin.contracts.requires) {
      const { alias, id: contract } = requirement;
      if (requirement.kind === "extensionPoint") {
        dependencies.push({ alias, point: contract });
        continue;
      }

      const provider = providers.get(contract);
      if (requirement.optional) {
        dependencies.push({ alias, contract, optional: true, provider });
      } else if (!provider) {
        throw new DougongError(
          "SERVICE_MISSING",
          `Installation '${installation.id}' requires missing Service '${contract}'`,
          { details: { outcome: "rejected", installation: installation.id, contract } },
        );
      } else {
        dependencies.push({ alias, contract, optional: false, provider });
      }
      if (provider) {
        const consumers = dependents.get(provider);
        if (consumers) consumers.add(installation);
        else dependents.set(provider, new Set([installation]));
      }
    }
    bindings.set(installation, dependencies);
  }
  return { bindings, dependents };
}

function dependencyLayers(
  bindings: ReadonlyMap<InstallationRecord, ReadonlyArray<DependencyBinding>>,
): InstallationLayers {
  function* providersOf(record: InstallationRecord) {
    for (const binding of bindings.get(record)!) {
      if ("provider" in binding && binding.provider) yield binding.provider;
    }
  }

  const depths = new Map<InstallationRecord, number>();
  walkDependencies(bindings.keys(), providersOf, {
    leave(record) {
      let depth = 0;
      for (const provider of providersOf(record))
        depth = Math.max(depth, depths.get(provider)! + 1);
      depths.set(record, depth);
    },
    cycle(records) {
      // Bindings walk consumer to provider. Diagnostics trace provider to consumer.
      const path = records.map((record) => record.id).reverse();
      throw new DougongError(
        "SERVICE_CYCLE",
        `Installation dependency cycle: ${path.join(" -> ")}`,
        {
          details: { outcome: "rejected", dependencyPath: path },
        },
      );
    },
  });

  // Declarations own the order of peers, independent of traversal or draft staging order.
  const layers: InstallationRecord[][] = [];
  for (const record of bindings.keys()) (layers[depths.get(record)!] ??= []).push(record);
  return Object.freeze(layers.map((layer) => Object.freeze(layer)));
}
