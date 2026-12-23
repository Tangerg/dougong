// An extension point collects what Plugins contribute. An event tells whoever listens right now.
import { createHost, definePlugin, install, remove } from 'dougong';
import { event, extensionPoint } from 'dougong/contracts';

interface Command {
  readonly title: string;
  run(): Promise<void>;
}
const Commands = extensionPoint<Command>('examples/commands');
const Saved = event<{ readonly file: string }>('examples/saved');

const palette = definePlugin({
  name: 'palette',
  requires: { commands: Commands },
  setup({ dependencies: { commands } }) {
    const show = () => {
      const titles = commands.get().map(({ value }) => value.title);
      console.log(`Commands: ${titles.join(', ') || 'none'}`);
    };
    show();
    commands.subscribe(show);
  },
});

const editor = definePlugin({
  name: 'editor',
  setup({ contributions, events }) {
    contributions.add(Commands, 'save', {
      title: 'Save',
      run: () => events.emit(Saved, { file: 'notes.md' }),
    });
  },
});

const statusBar = definePlugin({
  name: 'status-bar',
  setup({ events }) {
    events.on(Saved, ({ file }) => console.log(`${file} was saved`));
  },
});

const host = createHost();
await host.apply(
  await host.plan([
    install('palette', { plugin: palette }),
    install('editor', { plugin: editor }),
    install('status-bar', { plugin: statusBar }),
  ]),
);
await host.start();

const commands = host.contributions(Commands);
for (const entry of commands.get()) await commands.use(entry, (command) => command.run());
await host.apply(await host.plan([remove('editor')]));
await host.stop();

// Output:
// Commands: none
// Commands: Save
// notes.md was saved
// Commands: none
