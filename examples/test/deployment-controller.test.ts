import { describe, expect, it } from 'vitest';
import { createHost, definePlugin, type AnyPlugin } from 'dougong';
import { service } from 'dougong/contracts';
import type { Loader } from '@dougongjs/platform';
import { DeploymentController } from '../src/deployment-controller';

async function createFixture(load: Loader<AnyPlugin> = (reference) => reference) {
  const host = createHost({ name: 'deployment-controller-test' });
  await host.start();
  const deployment = new DeploymentController({
    id: 'deployment',
    host,
    apiVersion: '1.0.0',
    load,
  });
  const artifact = (
    name: string,
    revision: string,
    reference: AnyPlugin = definePlugin({ name, setup() {} }),
  ) =>
    deployment.catalog.add({
      revision,
      manifest: { name, version: '1.0.0' },
      reference,
    });
  const commits: Array<{ stateRevision: number; artifacts: string[] }> = [];
  let observedRevision = host.stateRevision;
  const observation = host.diagnostics.subscribe(() => {
    const snapshot = host.diagnostics.get();
    if (snapshot.stateRevision === observedRevision) return;
    observedRevision = snapshot.stateRevision;
    commits.push({
      stateRevision: snapshot.stateRevision,
      artifacts: snapshot.installations
        .map((installation) => `${installation.plugin.name}@${installation.origin?.revision}`)
        .sort(),
    });
  });
  return {
    host,
    deployment,
    artifact,
    commits,
    async [Symbol.asyncDispose]() {
      observation[Symbol.dispose]();
      try {
        await deployment[Symbol.asyncDispose]();
      } finally {
        await host.stop();
      }
    },
  };
}

describe('deployment requests', () => {
  it('commits concurrent revisions of one Registration in submission order', async () => {
    await using fixture = await createFixture();
    const { deployment, artifact, commits } = fixture;
    const first = artifact('shared', 'A');
    const second = artifact('shared', 'B');

    const results = await Promise.all([deployment.deploy([first]), deployment.deploy([second])]);

    expect(commits.map((commit) => commit.artifacts)).toEqual([['shared@A'], ['shared@B']]);
    expect(results.map((result) => result?.stateRevision)).toEqual(
      commits.map((commit) => commit.stateRevision),
    );
    expect(
      deployment.diagnostics.get().registrations.find(({ name }) => name === 'shared')?.activeOrigin
        ?.revision,
    ).toBe(second.origin.revision);
  });

  it('keeps each concurrent desired set intact through selection and removal', async () => {
    await using fixture = await createFixture();
    const { deployment, artifact, commits } = fixture;
    const first = artifact('common', 'A');
    const second = artifact('common', 'B');
    const left = artifact('left', 'one');
    const right = artifact('right', 'one');

    const results = await Promise.all([
      deployment.deploy([first, left]),
      deployment.deploy([second, right]),
    ]);

    expect(commits.map((commit) => commit.artifacts)).toEqual([
      ['common@A', 'left@one'],
      ['common@B', 'right@one'],
    ]);
    expect(results.map((result) => result?.stateRevision)).toEqual(
      commits.map((commit) => commit.stateRevision),
    );
    expect(
      deployment.diagnostics
        .get()
        .registrations.map(({ name }) => name)
        .toSorted(),
    ).toEqual([second.origin.manifest.name, right.origin.manifest.name]);
  });

  it('captures desired artifacts when submitted, before an earlier request finishes', async () => {
    const loading = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const blockedName = 'blocked';
    await using fixture = await createFixture(async (reference) => {
      if (reference.name === blockedName) {
        loading.resolve();
        await resume.promise;
      }
      return reference;
    });
    const { deployment, artifact, commits } = fixture;
    const blocked = artifact(blockedName, 'one');
    const captured = artifact('captured', 'one');
    const replacement = artifact('replacement', 'one');
    const first = deployment.deploy([blocked]);
    try {
      await loading.promise;
      const desired = [captured];
      const second = deployment.deploy(desired);
      desired[0] = replacement;
      resume.resolve();
      await Promise.all([first, second]);

      expect(commits.map((commit) => commit.artifacts)).toEqual([
        ['blocked@one'],
        ['captured@one'],
      ]);
    } finally {
      resume.resolve();
    }
  });

  it('preserves committed state on failed preparation and continues with the next request', async () => {
    const unavailableName = 'unavailable';
    const loadFailure = new Error('module unavailable');
    await using fixture = await createFixture((reference) => {
      if (reference.name === unavailableName) throw loadFailure;
      return reference;
    });
    const { deployment, artifact, commits } = fixture;
    const original = artifact('original', 'one');
    const unavailable = artifact(unavailableName, 'one');
    const replacement = artifact('replacement', 'one');
    await deployment.deploy([original]);

    const outcomes = await Promise.allSettled([
      deployment.deploy([unavailable]),
      deployment.deploy([replacement]),
    ]);

    expect(outcomes).toMatchObject([
      { status: 'rejected', reason: { code: 'MODULE_LOAD_FAILED' } },
      { status: 'fulfilled', value: { stateRevision: fixture.host.stateRevision } },
    ]);
    expect(commits.map((commit) => commit.artifacts)).toEqual([
      ['original@one'],
      ['replacement@one'],
    ]);
    expect(deployment.diagnostics.get().registrations.map(({ name }) => name)).toEqual([
      replacement.origin.manifest.name,
    ]);
  });

  it('rejects duplicate names before selection and preserves activation result semantics', async () => {
    await using fixture = await createFixture();
    const { deployment, artifact, commits } = fixture;
    const first = artifact('shared', 'A');
    const second = artifact('shared', 'B');

    await expect(deployment.deploy([first, second])).rejects.toThrow(
      "Duplicate selected Registration 'shared'",
    );
    expect(deployment.diagnostics.get().registrations).toEqual([]);
    await expect(deployment.deploy([first])).resolves.toMatchObject({
      stateRevision: fixture.host.stateRevision + 1,
    });
    await expect(deployment.deploy([first])).resolves.toBeUndefined();
    await expect(deployment.deploy([])).resolves.toMatchObject({
      stateRevision: fixture.host.stateRevision + 1,
    });
    await expect(deployment.deploy([])).resolves.toBeUndefined();
    expect(commits.map((commit) => commit.artifacts)).toEqual([['shared@A'], []]);
    expect(deployment.diagnostics.get().registrations).toEqual([]);
  });

  it('disposes during loading and rejects queued deployments while leaving Host ownership intact', async () => {
    const loading = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const loadedNames: string[] = [];
    await using fixture = await createFixture(async (reference) => {
      loadedNames.push(reference.name);
      loading.resolve();
      await resume.promise;
      return reference;
    });
    const { deployment, artifact, commits } = fixture;
    const first = artifact('first', 'one');
    const second = artifact('second', 'one');
    let finished = 0;
    const outcomes = Promise.allSettled(
      [first, second].map((item) => deployment.deploy([item]).finally(() => finished++)),
    );
    try {
      await loading.promise;
      await deployment[Symbol.asyncDispose]();

      expect(finished).toBe(2);
      expect(await outcomes).toMatchObject([
        { status: 'rejected', reason: { name: 'AbortError' } },
        { status: 'rejected', reason: { name: 'AbortError' } },
      ]);
      expect(loadedNames).toEqual([first.origin.manifest.name]);
      expect(commits).toEqual([]);
      expect(deployment.diagnostics.get().status).toBe('disposed');
      expect(fixture.host.status).toBe('running');
      await expect(deployment.deploy([second])).rejects.toMatchObject({
        code: 'PLATFORM_UNAVAILABLE',
      });
    } finally {
      resume.resolve();
    }
  });

  it('never admits old deployments into the session reopened after failed removal', async () => {
    const value = service<number>('deployment/value');
    const loading = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const loaded: string[] = [];
    await using fixture = await createFixture(async (reference) => {
      loaded.push(reference.name);
      if (reference.name === 'blocked') {
        loading.resolve();
        await resume.promise;
      }
      return reference;
    });
    const { deployment, artifact, host } = fixture;
    const provider = artifact(
      'provider',
      'one',
      definePlugin({
        name: 'provider',
        provides: { value },
        setup: () => ({ value: 1 }),
      }),
    );
    const blocked = artifact('blocked', 'one');
    const queued = artifact('queued', 'one');
    await deployment.deploy([provider]);
    const outcomes = Promise.allSettled([
      deployment.deploy([provider, blocked]),
      ...Array.from({ length: 8 }, () => deployment.deploy([provider, queued])),
    ]);
    try {
      await loading.promise;
      await host.use(value, async () => {
        await expect(deployment[Symbol.asyncDispose]()).rejects.toMatchObject({
          code: 'HOST_BUSY',
        });
      });
      const results = await outcomes;
      expect(loaded).toEqual(['provider', 'blocked']);
      for (const result of results)
        expect(result).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
      await deployment.deploy([provider, queued]);
      expect(loaded).toEqual(['provider', 'blocked', 'queued']);
    } finally {
      resume.resolve();
    }
  });

  it('rejects disposal from setup without waiting on its own deployment', async () => {
    await using fixture = await createFixture();
    const { deployment } = fixture;
    const plugin = definePlugin({
      name: 'reentrant',
      async setup() {
        await expect(deployment[Symbol.asyncDispose]()).rejects.toMatchObject({
          code: 'PLATFORM_BUSY',
        });
      },
    });
    await deployment.deploy([fixture.artifact(plugin.name, 'one', plugin)]);
    expect(
      deployment.diagnostics.get().registrations.find(({ name }) => name === 'reentrant')?.status,
    ).toBe('installed');
  });
});
