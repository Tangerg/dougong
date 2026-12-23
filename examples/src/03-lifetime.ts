// A Lifetime owns what a Plugin opens. It ends the work first and then closes in reverse order.
import { once } from 'node:events';
import { createHost, definePlugin, install, type LifetimeContext } from 'dougong';
import { service } from 'dougong/contracts';

interface Documents {
  open(name: string): () => Promise<void>;
}
const Documents = service<Documents>('examples/documents');

function open(lifetime: LifetimeContext, name: string) {
  console.log(`open ${name}`);
  lifetime.defer(() => console.log(`close ${name}`));
}

const editor = definePlugin({
  name: 'editor',
  provides: { documents: Documents },
  setup({ lifetime }) {
    // The window shows the index, so the index closes last.
    open(lifetime, 'index');
    open(lifetime, 'window');
    lifetime.spawn(async (signal) => {
      console.log('watch the disk');
      await once(signal, 'abort');
      console.log('stop watching');
    });
    return {
      documents: {
        // Each document has a Lifetime of its own, which can end before the editor does.
        open(name) {
          const document = lifetime.child(name);
          open(document, name);
          return document.dispose;
        },
      },
    };
  },
});

const host = createHost();
await host.apply(await host.plan([install('editor', { plugin: editor })]));
await host.start();
const close = host.use(Documents, (documents) => documents.open('notes.md'));
host.use(Documents, (documents) => documents.open('todo.md'));
await close();
await host.stop();

// Output:
// open index
// open window
// watch the disk
// open notes.md
// open todo.md
// close notes.md
// close todo.md
// stop watching
// close window
// close index
