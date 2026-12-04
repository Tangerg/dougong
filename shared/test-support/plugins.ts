import {
  definePlugin,
  type AnyPlugin,
  type ChangeSet,
  type Host,
  type PluginAuthoring,
  type Provisions,
  type Requirements,
} from "dougong";

export function stagePlugin<Requires extends Requirements = {}, Provides extends Provisions = {}>(
  change: ChangeSet,
  declaration: PluginAuthoring<void, Requires, Provides>,
  id = declaration.name,
) {
  const plugin: AnyPlugin = definePlugin<void, Requires, Provides>(declaration);
  change.install(id, { plugin });
}

export async function installPlugin<
  Requires extends Requirements = {},
  Provides extends Provisions = {},
>(host: Host, declaration: PluginAuthoring<void, Requires, Provides>, id = declaration.name) {
  const change = host.change();
  stagePlugin(change, declaration, id);
  await host.apply(await host.plan(change));
}
