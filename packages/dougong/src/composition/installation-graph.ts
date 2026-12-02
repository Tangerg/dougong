import {
  requiredContract,
  type ContractKind,
  type ExtensionPointIdentity,
} from "../contracts/contracts.js";
import { rememberContractKind } from "../contracts/contract-registry.js";
import {
  DougongError,
  serviceConflictCode,
  serviceCycleCode,
  serviceMissingCode,
} from "../contracts/errors.js";
import type { InstallationDeclaration, InstallationRecord } from "./installation.js";

type ServiceBinding<Provider> = { readonly contract: string } & (
  | { readonly optional: false; readonly provider: Provider }
  | { readonly optional: true; readonly provider: Provider | undefined }
);

type DependencyBinding = { readonly alias: string } & (
  { readonly point: ExtensionPointIdentity } | ServiceBinding<InstallationRecord>
);

export type BindingReport = { readonly installation: string } & ServiceBinding<string>;

// Immutable candidate graphs preserve the previous declaration versions for rollback.
export class InstallationGraph {
  readonly declarations: ReadonlyMap<InstallationRecord, InstallationDeclaration>;
  readonly byId: ReadonlyMap<string, InstallationRecord>;
  readonly order: ReadonlyArray<InstallationRecord>;
  readonly layers: ReadonlyArray<ReadonlyArray<InstallationRecord>>;
  readonly providers: ReadonlyMap<string, InstallationRecord>;
  readonly dependents: ReadonlyMap<InstallationRecord, ReadonlySet<InstallationRecord>>;
  readonly contractKinds: ReadonlyMap<string, ContractKind>;
  readonly #dependencies: ReadonlyMap<InstallationRecord, ReadonlyArray<DependencyBinding>>;
  #bindingReport: ReadonlyArray<BindingReport> | undefined;

  constructor(declarations: ReadonlyMap<InstallationRecord, InstallationDeclaration>) {
    const installations = [...declarations.keys()];
    const contractKinds = new Map<string, ContractKind>();
    const providers = collectProviders(declarations, contractKinds);
    const { bindings, dependents, indegree } = bindRequirements(
      declarations,
      providers,
      contractKinds,
    );
    const { order, layers } = sortDependencies(installations, dependents, indegree);
    this.declarations = declarations;
    this.byId = new Map(installations.map((installation) => [installation.id, installation]));
    this.order = Object.freeze(order);
    this.layers = Object.freeze(layers.map((layer) => Object.freeze(layer)));
    this.providers = providers;
    this.dependents = dependents;
    this.contractKinds = contractKinds;
    this.#dependencies = bindings;
  }

  declarationFor(installation: InstallationRecord) {
    const declaration = this.declarations.get(installation);
    if (!declaration) throw new Error(`Installation '${installation.id}' is not in this graph`);
    return declaration;
  }

  dependenciesFor(installation: InstallationRecord): ReadonlyArray<DependencyBinding> {
    return this.#dependencies.get(installation)!;
  }

  bindings(installations?: ReadonlyArray<InstallationRecord>): ReadonlyArray<BindingReport> {
    if (installations) return this.#projectBindings(installations);
    return (this.#bindingReport ??= this.#projectBindings(this.order));
  }

  #projectBindings(installations: ReadonlyArray<InstallationRecord>): ReadonlyArray<BindingReport> {
    return Object.freeze(
      installations.flatMap((installation) =>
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
    );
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
      for (const dependent of this.dependents.get(installation) ?? []) queue.push(dependent);
    }
  }
}

function collectProviders(
  declarations: ReadonlyMap<InstallationRecord, InstallationDeclaration>,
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
  declarations: ReadonlyMap<InstallationRecord, InstallationDeclaration>,
  providers: ReadonlyMap<string, InstallationRecord>,
  contractKinds: Map<string, ContractKind>,
) {
  const bindings = new Map<InstallationRecord, ReadonlyArray<DependencyBinding>>();
  const dependents = new Map<InstallationRecord, Set<InstallationRecord>>();
  const indegree = new Map([...declarations.keys()].map((installation) => [installation, 0]));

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
      if (!provider) continue;
      if (provider === installation) {
        throw new DougongError(
          serviceCycleCode,
          `Installation '${installation.id}' cannot require Service '${token.id}' that it provides`,
          {
            details: {
              outcome: "rejected",
              installation: installation.id,
              contract: token.id,
              dependencyPath: [installation.id, installation.id],
            },
          },
        );
      }

      const targets = dependents.get(provider) ?? new Set();
      if (targets.has(installation)) continue;
      targets.add(installation);
      dependents.set(provider, targets);
      indegree.set(installation, (indegree.get(installation) ?? 0) + 1);
    }
    bindings.set(installation, dependencies);
  }
  return { bindings, dependents, indegree };
}

function sortDependencies(
  installations: ReadonlyArray<InstallationRecord>,
  dependents: ReadonlyMap<InstallationRecord, ReadonlySet<InstallationRecord>>,
  indegree: Map<InstallationRecord, number>,
) {
  // Independent peers follow committed declaration order, even if their drafts were staged in reverse.
  const positions = new Map(installations.map((installation, index) => [installation, index]));
  let frontier = installations.filter((installation) => indegree.get(installation) === 0);
  const order: InstallationRecord[] = [];
  const layers: InstallationRecord[][] = [];
  while (frontier.length) {
    frontier.sort((left, right) => positions.get(left)! - positions.get(right)!);
    const layer = frontier;
    frontier = [];
    layers.push(layer);
    for (const installation of layer) {
      order.push(installation);
      for (const dependent of dependents.get(installation) ?? []) {
        const next = (indegree.get(dependent) ?? 0) - 1;
        indegree.set(dependent, next);
        if (!next) frontier.push(dependent);
      }
    }
  }

  if (order.length !== installations.length) {
    const cycle = findDependencyCycle(dependents, indegree);
    throw new DougongError(
      serviceCycleCode,
      `Installation dependency cycle: ${cycle.map((installation) => installation.id).join(" -> ")}`,
      {
        details: {
          outcome: "rejected",
          dependencyPath: cycle.map((installation) => installation.id),
        },
      },
    );
  }
  return { order, layers };
}

// After topological sorting, every remaining node has a remaining predecessor. Following
// those edges must revisit a node; reverse that segment to report provider → consumer order.
function findDependencyCycle(
  dependents: ReadonlyMap<InstallationRecord, ReadonlySet<InstallationRecord>>,
  indegree: ReadonlyMap<InstallationRecord, number>,
) {
  const predecessor = new Map<InstallationRecord, InstallationRecord>();
  for (const [provider, consumers] of dependents) {
    if (!indegree.get(provider)) continue;
    for (const consumer of consumers) predecessor.set(consumer, provider);
  }
  let current = predecessor.keys().next().value!;
  const visited = new Map<InstallationRecord, number>();
  while (!visited.has(current)) {
    visited.set(current, visited.size);
    current = predecessor.get(current)!;
  }
  return [...Array.from(visited.keys()).slice(visited.get(current)!), current].reverse();
}
