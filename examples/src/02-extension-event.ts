import {
  disposeSymbol,
  createHost,
  definePlugin,
  event,
  extensionPoint,
  type Contribution,
  type ContributionView,
} from "dougong";
import { exampleResult, type ExampleResult } from "./example.js";

interface Command {
  readonly id: string;
  run(): Promise<void>;
}

interface CommandExecuted {
  readonly id: string;
}

const COMMANDS = extensionPoint<Command>("examples/commands");
const COMMAND_EXECUTED = event<CommandExecuted>("examples/command-executed");

export async function extensionAndEvent(): Promise<ExampleResult> {
  const executed: string[] = [];
  let commands!: ContributionView<Command>;
  let contribution!: Contribution<Command>;

  const shellPlugin = definePlugin({
    name: "examples.commands.shell",
    requires: { commands: COMMANDS },
    setup(context) {
      commands = context.dependencies.commands;
      context.events.on(COMMAND_EXECUTED, ({ id }) => executed.push(id));
    },
  });

  const helloPlugin = definePlugin({
    name: "examples.commands.hello",
    setup(context) {
      const commandId = "hello";
      contribution = context.contributions.add(COMMANDS, commandId, {
        id: commandId,
        run: () => context.events.emit(COMMAND_EXECUTED, { id: commandId }),
      });
    },
  });

  await using host = createHost({ name: "extension-event" });
  const initial = host.change();
  initial.install(shellPlugin, { id: "shell" });
  initial.install(helloPlugin, { id: "hello" });
  await host.apply(await host.plan(initial));
  await host.start();

  const published = commands.get().length;
  const commandId = commands.get()[0];
  if (!commandId) throw new TypeError("The command contribution was not published");
  await commands.use(commandId, (command) => command.run());

  contribution[disposeSymbol]();
  const remaining = commands.get().length;

  return exampleResult({
    id: "02",
    title: "An open contribution set and a transient fact",
    facts: [
      `The shell read an immutable ID snapshot listing ${published} contribution.`,
      `The Event delivered ${executed.join(", ")} and then kept nothing — it is not a query API.`,
      `Disposing the Contribution left ${remaining} entries, without touching the contributor.`,
    ],
  });
}
