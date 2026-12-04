import {
  requiredContract,
  type ContractKind,
  type ExtensionPointIdentity,
} from "../contracts/contracts.js";
import { rememberContractKind, type ContractRegistry } from "../contracts/contract-registry.js";
import {
  DougongError,
  serviceConflictCode,
  serviceCycleCode,
  serviceMissingCode,
} from "../errors/dougong-error.js";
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
  { readonly point: ExtensionPointIdentity } | ServiceBinding<InstallationRecord>
);

export type BindingReport = { readonly installation: string } & ServiceBinding<string>;

export type InstallationLayers = ReadonlyArray<ReadonlyArray<InstallationRecord>>;

function isResolved(declaration: GraphDeclaration): declaration is ResolvedInstallationDeclaration {
  return Object.hasOwn(declaration, "configuration");
}

// Immutable candidate graphs preserve the previous declaration versions for rollback.
export class InstallationGraph {
  readonly #declarations = new Map<InstallationRecord, ResolvedInstallationDeclaration>();
  readonly byId: ReadonlyMap<string, InstallationRecord>;
  readonly order: ReadonlyArray<InstallationRecord>;
  readonly layers: InstallationLayers;
  readonly providers: ReadonlyMap<string, InstallationRecord>;
  readonly #dependents: ReadonlyMap<InstallationRecord, ReadonlySet<InstallationRecord>>;
  readonly contractKinds: ReadonlyMap<string, ContractKind>;
  readonly #dependencies: ReadonlyMap<InstallationRecord, ReadonlyArray<DependencyBinding>>;
  #bindingReport: ReadonlyArray<BindingReport> | undefined;

  private constructor(declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>) {
    const contractKinds = new Map<string, ContractKind>();
    const providers = collectProviders(declarations, contractKinds);
    const { bindings, dependents } = bindRequirements(declarations, providers, contractKinds);
    this.byId = new Map(Array.from(declarations.keys(), (record) => [record.id, record]));
    this.layers = dependencyLayers(bindings);
    this.order = Object.freeze(this.layers.flat());
    this.providers = providers;
    this.#dependents = dependents;
    this.contractKinds = contractKinds;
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
    contracts: ContractRegistry,
    validity: AbortSignal,
  ) {
    const candidate = new InstallationGraph(declarations);
    // Reject invalid bindings before calling any application validator.
    contracts.assertKinds(candidate.contractKinds);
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
  affectedByTransitionTo(other: InstallationGraph, changed: ReadonlyArray<InstallationRecord>) {
    const affected = new Set<InstallationRecord>();
    this.#expand(changed, affected);
    other.#expand(changed, affected);
    return affected;
  }

  #expand(changed: ReadonlyArray<InstallationRecord>, affected: Set<InstallationRecord>) {
    const queue = [...changed];
    const visited = new Set<InstallationRecord>();
    for (let index = 0; index < queue.length; index++) {
      const installation = queue[index]!;
      if (visited.has(installation)) continue;
      visited.add(installation);
      affected.add(installation);
      for (const dependent of this.#dependents.get(installation) ?? []) queue.push(dependent);
    }
  }
}

function collectProviders(
  declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>,
  contractKinds: Map<string, ContractKind>,
) {
  const providers = new Map<string, InstallationRecord>();
  for (const [installation, declaration] of declarations) {
    for (const token of Object.values(declaration.plugin.provides)) {
      rememberContractKind(contractKinds, token);
      const previous = providers.get(token.id);
      if (previous) {
        throw new DougongError(
          serviceConflictCode,
          `Service '${token.id}' is provided by both '${previous.id}' and '${installation.id}'`,
          {
            details: {
              outcome: "rejected",
              contract: token.id,
              affectedInstallations: [previous.id, installation.id],
            },
          },
        );
      }
      providers.set(token.id, installation);
    }
  }
  return providers;
}

function bindRequirements(
  declarations: ReadonlyMap<InstallationRecord, GraphDeclaration>,
  providers: ReadonlyMap<string, InstallationRecord>,
  contractKinds: Map<string, ContractKind>,
) {
  const bindings = new Map<InstallationRecord, ReadonlyArray<DependencyBinding>>();
  const dependents = new Map<InstallationRecord, Set<InstallationRecord>>();

  for (const [installation, declaration] of declarations) {
    const dependencies: DependencyBinding[] = [];
    for (const [alias, requirement] of Object.entries(declaration.plugin.requires)) {
      const token = requiredContract(requirement);
      rememberContractKind(contractKinds, token);
      if (token.kind === "extensionPoint") {
        dependencies.push({ alias, point: token });
        continue;
      }

      const contract = token.id;
      const provider = providers.get(contract);
      if (requirement.kind === "optional") {
        dependencies.push({ alias, contract, optional: true, provider });
      } else if (!provider) {
        throw new DougongError(
          serviceMissingCode,
          `Installation '${installation.id}' requires missing Service '${token.id}'`,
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
  // A null depth marks the current path. Completed providers already know their longest dependency chain.
  const depths = new Map<InstallationRecord, number | null>();
  function enter(record: InstallationRecord) {
    depths.set(record, null);
    return { record, requirements: bindings.get(record)!.values(), depth: 0 };
  }

  for (const record of bindings.keys()) {
    if (depths.has(record)) continue;
    const stack = [enter(record)];
    while (stack.length) {
      const frame = stack.at(-1)!;
      const next = frame.requirements.next();
      if (next.done) {
        depths.set(frame.record, frame.depth);
        stack.pop();
        const parent = stack.at(-1);
        if (parent) parent.depth = Math.max(parent.depth, frame.depth + 1);
        continue;
      }
      const binding = next.value;
      if ("point" in binding || !binding.provider) continue;
      const provider = binding.provider;
      const depth = depths.get(provider);
      if (depth === null) {
        const first = stack.findIndex((entry) => entry.record === provider);
        const path = stack.slice(first).map((entry) => entry.record.id);
        path.push(provider.id);
        path.reverse(); // Bindings walk consumer to provider. Diagnostics trace provider to consumer.
        throw new DougongError(
          serviceCycleCode,
          `Installation dependency cycle: ${path.join(" -> ")}`,
          {
            details: { outcome: "rejected", dependencyPath: path },
          },
        );
      }
      if (depth === undefined) stack.push(enter(provider));
      else frame.depth = Math.max(frame.depth, depth + 1);
    }
  }

  // Declarations own the order of peers, independent of traversal or draft staging order.
  const layers: InstallationRecord[][] = [];
  for (const record of bindings.keys()) (layers[depths.get(record)!] ??= []).push(record);
  return Object.freeze(layers.map((layer) => Object.freeze(layer)));
}
