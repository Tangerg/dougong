// A deployment states which builds should run. The Platform finds the way there in one commit.
import { createPlatform, type ArtifactInput, type Platform } from '@dougongjs/platform';
import { createHost, DougongError, type PluginContext } from 'dougong';

async function deploy<Reference>(
  platform: Platform<Reference>,
  artifacts: ReadonlyArray<ArtifactInput<Reference>>,
) {
  const names = artifacts.map(({ manifest }) => manifest.name);
  const others = platform.diagnostics
    .get()
    .map(({ name }) => name)
    .filter((name) => !names.includes(name));
  platform.select(...artifacts);
  platform.deselect(...others);
  await platform.deliver({ install: names, remove: others });
}

const host = createHost();
await host.start();
const platform = createPlatform({
  id: 'services',
  host,
  apiVersion: '1.0.0',
  load(name: string) {
    if (name.startsWith('broken')) throw new Error(`${name} has no such file`);
    return {
      name,
      setup({ lifetime }: PluginContext) {
        console.log(`+ ${name}`);
        lifetime.defer(() => console.log(`- ${name}`));
      },
    };
  },
});
const build = (name: string, version: string, reference = `${name} ${version}`) => ({
  revision: reference,
  manifest: { name, version },
  reference,
});
const running = () => {
  const { revision, installations } = host.diagnostics.get();
  console.log(`${revision}: ${installations.map(({ pluginName }) => pluginName).join(', ')}`);
};

await deploy(platform, [build('api', '1.0.0'), build('legacy', '1.0.0')]);
running();
try {
  await deploy(platform, [build('api', '2.0.0', 'broken api'), build('worker', '1.0.0')]);
} catch (error) {
  if (!(error instanceof DougongError)) throw error;
  console.log(`${error.code}: ${(error.cause as Error).message}`);
}
running();
await deploy(platform, [build('api', '2.0.0'), build('worker', '1.0.0')]);
running();
await host.stop();

// Output:
// + api 1.0.0
// + legacy 1.0.0
// 2: api 1.0.0, legacy 1.0.0
// ARTIFACT_UNAVAILABLE: broken api has no such file
// 2: api 1.0.0, legacy 1.0.0
// - legacy 1.0.0
// - api 1.0.0
// + api 2.0.0
// + worker 1.0.0
// 3: api 2.0.0, worker 1.0.0
// - worker 1.0.0
// - api 2.0.0
