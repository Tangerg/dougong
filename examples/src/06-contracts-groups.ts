import { createHost, definePlugin } from 'dougong';
import { optional, service, type Service } from 'dougong/contracts';
import type { ExampleResult } from './example.ts';

interface WorkspaceStore {
  readonly workspace: string;
  readonly version: number;
}

const workspaceStore = (workspace: string) =>
  service<WorkspaceStore>(`examples/workspaces/${encodeURIComponent(workspace)}/store`);
const alphaWorkspaceId = 'alpha';
const betaWorkspaceId = 'beta';
const ALPHA_STORE = workspaceStore(alphaWorkspaceId);
const BETA_STORE = workspaceStore(betaWorkspaceId);

function storePlugin(name: string, token: Service<WorkspaceStore>, workspace: string) {
  return definePlugin({
    name,
    provides: { store: token },
    setup: (_context, version: number) => ({ store: { workspace, version } }),
  });
}

function readerPlugin(name: string, token: Service<WorkspaceStore>, trace: string[]) {
  return definePlugin({
    name,
    requires: { store: token },
    setup({ dependencies }) {
      trace.push(`${dependencies.store.workspace}@${dependencies.store.version}`);
    },
  });
}

export async function contractsAndGroups(): Promise<ExampleResult> {
  const trace: string[] = [];
  await using host = createHost({ name: 'contracts-groups' });
  const initial = host.change();
  const alpha = initial.group(alphaWorkspaceId);
  const beta = initial.group(betaWorkspaceId);
  const alphaProvider = initial.install(
    'alpha-store',
    {
      plugin: storePlugin('examples.workspaces.alpha.store', ALPHA_STORE, alphaWorkspaceId),
      configuration: 1,
    },
    alpha,
  );
  const betaProvider = initial.install(
    'beta-store',
    {
      plugin: storePlugin('examples.workspaces.beta.store', BETA_STORE, betaWorkspaceId),
      configuration: 1,
    },
    beta,
  );
  initial.install(
    'alpha-reader',
    { plugin: readerPlugin('examples.workspaces.alpha.reader', ALPHA_STORE, trace) },
    alpha,
  );
  initial.install(
    'beta-reader',
    { plugin: readerPlugin('examples.workspaces.beta.reader', BETA_STORE, trace) },
    beta,
  );
  await host.apply(await host.plan(initial));
  await host.start();

  const alphaWorkspace = await host.use(ALPHA_STORE, (store) => store.workspace);
  const betaWorkspace = await host.use(BETA_STORE, (store) => store.workspace);
  const atStartup = [...trace];
  const change = host.change();
  change.configure(alphaProvider, 2);
  change.configure(betaProvider, 2);
  const plan = await host.plan(change);
  await host.apply(plan);
  const versions = `alpha@${await host.use(ALPHA_STORE, (store) => store.version)}, beta@${await host.use(BETA_STORE, (store) => store.version)}`;

  const remove = host.change();
  remove.removeGroup(alpha);
  await host.apply(await host.plan(remove));
  const alphaAvailable = await host.use(optional(ALPHA_STORE), (store) => store !== undefined);
  const betaSurvived = await host.use(BETA_STORE, (store) => store.version);

  return {
    title: 'One shape, many identities, and who owns which subtree',
    facts: [
      `Two identities resolve to different Service values = ${alphaWorkspace !== betaWorkspace}.`,
      `At startup the readers observed ${atStartup.join(', ')}.`,
      `One Plan explained ${plan.report.impact.length} affected Installations and published ${versions}.`,
      `Removing /alpha removed its installation subtree; ALPHA_STORE available = ${alphaAvailable}.`,
      `Ownership is structural, not transitive: /beta kept serving version ${betaSurvived}.`,
    ],
  };
}
