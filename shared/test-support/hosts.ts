import {
  createHost,
  install,
  type Edit,
  type Host,
  type HostOptions,
  type PluginContext,
} from 'dougong';

export async function change(host: Host, ...edits: readonly Edit[]) {
  await host.apply(await host.plan(edits));
}

export async function runningHost(edits: readonly Edit[], options?: HostOptions) {
  const host = createHost(options);
  await change(host, ...edits);
  await host.start();
  return host;
}

// Hands the context of a running Plugin to the test.
export async function runningPlugin(options?: HostOptions) {
  let context!: PluginContext;
  const plugin = {
    name: 'subject',
    setup(value: PluginContext) {
      context = value;
    },
  };
  const host = await runningHost([install('subject', { plugin })], options);
  return { host, context };
}
