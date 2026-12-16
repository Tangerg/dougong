import { createHost, definePlugin, type ContributionView } from "dougong";
import { extensionPoint } from "dougong/contracts";
import { createPlatform, memoryLoader, allowPermissions } from "@dougongjs/platform";
import { actionActivation, type ActionDeclaration } from "./action-declaration.ts";
import type { ExampleResult } from "./example.ts";

type Command = ActionDeclaration & { readonly run: () => string };
const remoteAction = Object.freeze({ id: "remote.run", title: "Run remote command" });
const actions: ReadonlyArray<ActionDeclaration> = Object.freeze([remoteAction]);
const COMMANDS = extensionPoint<Command>("examples/platform/commands");

export async function lazyPlatform(): Promise<ExampleResult> {
  let commands!: ContributionView<Command>;
  const shell = definePlugin({
    name: "examples.platform.shell",
    requires: { commands: COMMANDS },
    setup({ dependencies }) {
      commands = dependencies.commands;
    },
  });
  const active = definePlugin({
    name: "examples.platform.remote-command",
    setup({ contributions }) {
      for (const action of actions)
        contributions.add(COMMANDS, action.id, { ...action, run: () => "loaded" });
    },
  });
  await using host = createHost({ name: "lazy-platform" });
  const initial = host.change();
  initial.install("shell", { plugin: shell });
  await host.apply(await host.plan(initial));
  await host.start();
  await using platform = createPlatform({
    id: "commands",
    host,
    apiVersion: "1.0.0",
    authorize: allowPermissions(["network"]),
    load: memoryLoader([["remote", active]]),
  });
  const [registration] = await platform.select([
    platform.catalog.add({
      revision: "remote-content-1",
      manifest: {
        name: active.name,
        version: "1.0.0",
        activation: actions.map(actionActivation),
        permissions: ["network"],
      },
      reference: "remote",
    }),
  ]);
  const preview = platform.preview(actionActivation(remoteAction));
  const before = commands.get().length;
  await platform.activate(actionActivation(remoteAction));
  const published = commands.get()[0];
  if (!published) throw new Error("Activation did not publish the command");
  const command = await commands.use(published, ({ title, run }) => ({
    title,
    output: run(),
  }));
  const after = commands.get().length;
  await platform.activate([], { remove: [registration] });
  return {
    title: "Code that arrives from outside the build",
    facts: [
      `The data-only preview described ${preview.selections.length} selection and ${preview.blockers.length} blockers.`,
      `Before activation the ExtensionPoint held ${before} executable commands; loading published ${after}.`,
      `The borrowed command returned '${command.output}', and its implementation came from the committed Artifact origin.`,
      `Action '${remoteAction.id}' supplied the title '${command.title}' and the contribution '${published.key}' from Installation '${published.installation}'; its event '${actionActivation(remoteAction)}' loaded the Artifact.`,
      "Manifest, permission and loading policy stayed in Platform; capability semantics stayed in Core.",
    ],
  };
}
