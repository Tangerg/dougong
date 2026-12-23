// A Plugin from outside the application is known by its manifest and loaded when it is needed.
import { allowPermissions, createPlatform } from '@dougongjs/platform';
import { createHost, definePlugin } from 'dougong';
import { extensionPoint } from 'dougong/contracts';

const Formats = extensionPoint<string>('examples/formats');
const exporter = (...formats: readonly string[]) =>
  definePlugin({
    name: 'exporter',
    setup({ contributions }) {
      for (const format of formats) contributions.add(Formats, format, format);
    },
  });

// An application that downloads its Plugins passes importPlugin instead and selects them by URL.
const modules = { 'exporter-1.js': exporter('PDF'), 'exporter-2.js': exporter('PDF', 'HTML') };

const host = createHost();
await host.start();
const platform = createPlatform({
  id: 'extensions',
  host,
  apiVersion: '1.2.0',
  authorize: allowPermissions('files:write'),
  load(reference: keyof typeof modules) {
    console.log(`load ${reference}`);
    return modules[reference];
  },
});

function show() {
  const [{ selected, installed } = {}] = platform.diagnostics.get();
  const formats = host
    .contributions(Formats)
    .get()
    .map(({ value }) => value);
  console.log(
    `selected ${selected?.manifest.version}, installed ${installed?.manifest.version},`
      + ` exports ${formats.join(' and ') || 'nothing'}`,
  );
}

const manifest = {
  name: 'exporter',
  activation: ['command:export'],
  permissions: ['files:write'],
};
platform.select({
  revision: 'a',
  manifest: { ...manifest, version: '1.0.0' },
  reference: 'exporter-1.js',
});
show();
await platform.deliver({ event: 'command:export' });
show();

// An update is chosen first and delivered when it suits the application.
platform.select({
  revision: 'b',
  manifest: { ...manifest, version: '2.0.0' },
  reference: 'exporter-2.js',
});
show();
await platform.deliver({ install: ['exporter'] });
show();
await host.stop();

// Output:
// selected 1.0.0, installed undefined, exports nothing
// load exporter-1.js
// selected 1.0.0, installed 1.0.0, exports PDF
// selected 2.0.0, installed 1.0.0, exports PDF
// load exporter-2.js
// selected 2.0.0, installed 2.0.0, exports PDF and HTML
