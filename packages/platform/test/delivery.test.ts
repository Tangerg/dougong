import { definePlugin } from 'dougong';
import { service } from 'dougong/contracts';
import { describe, expect, it, vi } from 'vitest';
import { change, runningHost } from '../../../shared/test-support/hosts';
import { install, remove } from 'dougong';
import { defineManifest } from '@dougongjs/platform';
import { build, installedModules, runningPlatform } from './fixtures';

const dark = build('dark');

describe('selection', () => {
  it('refuses an Artifact for another API, and with it everything selected in the same call', async () => {
    const { platform } = await runningPlatform({ apiVersion: '2.1.0' });
    const future = build('future', '1', { apiVersion: '^3.0.0' });
    expect(() => platform.select(build('markdown', '1', { apiVersion: '^2.0.0' }), future)).toThrow(
      expect.objectContaining({ code: 'API_INCOMPATIBLE' }),
    );
    expect(platform.diagnostics.get()).toEqual([]);
  });

  it('refuses a revision that could not be compared, such as a number in a JSON file', async () => {
    const { platform } = await runningPlatform();
    const numbered = { ...build('markdown'), revision: 1 as unknown as string };
    expect(() => platform.select(numbered)).toThrow("The revision of 'markdown' is not a string");
  });

  it('refuses two builds of one name, because either could be meant', async () => {
    const { platform } = await runningPlatform();
    const select = () => platform.select(build('markdown', '1'), build('markdown', '2'));
    expect(select).toThrow("'markdown' is selected twice in one call");
    expect(platform.diagnostics.get()).toEqual([]);
  });

  it('counts a prerelease like any other version', async () => {
    const { host, platform } = await runningPlatform({ apiVersion: '2.1.0-beta.1' });
    platform.select(
      build('parser', '1', { version: '1.1.0-beta.1' }),
      build('markdown', '1', { apiVersion: '^2.0.0', dependencies: { parser: '^1.0.0' } }),
    );
    await platform.deliver({ event: 'startup' });
    expect(installedModules(host)).toEqual(['parser@1', 'markdown@1']);
  });

  it('changes nothing in the Host', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('markdown'));
    await platform.deliver({ event: 'startup' });
    platform.select(build('markdown', '2'), build('spelling'));
    platform.deselect('markdown');
    expect(installedModules(host)).toEqual(['markdown@1']);
  });
});

describe('changes', () => {
  it('installs what lists the event after its dependencies, all in one commit', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(
      build('markdown', '1', { activation: ['document'], dependencies: { parser: '^1.0.0' } }),
      build('spelling', '1', { activation: ['document', 'startup'] }),
      build('theme'),
      build('parser', '1', { activation: [], dependencies: { grammar: '1.x' } }),
      build('grammar', '1', { activation: [], dependencies: { markdown: '*' } }),
    );
    const { revision } = host.diagnostics.get();
    await platform.deliver({ event: 'document' });
    expect(installedModules(host)).toEqual(['grammar@1', 'parser@1', 'markdown@1', 'spelling@1']);
    expect(host.diagnostics.get().revision).toBe(revision + 1);
    await platform.deliver({ event: 'unknown' });
    expect(host.diagnostics.get().revision).toBe(revision + 1);
  });

  it('updates to the selected build and leaves everything else running', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('parser'), build('markdown'));
    await platform.deliver({ event: 'startup' });
    const [parser] = host.diagnostics.get().installations;
    platform.select(build('markdown', '2'), build('theme', '2'));
    await platform.deliver({ install: ['parser', 'markdown'] });
    expect(installedModules(host)).toEqual(['parser@1', 'markdown@2']);
    expect(host.diagnostics.get().installations[0]).toEqual(parser);
  });

  it('tells builds of one version apart', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('markdown', '1', { version: '1.0.0' }));
    await platform.deliver({ event: 'startup' });
    platform.select(build('markdown', '2', { version: '1.0.0' }));
    await platform.deliver({ event: 'startup' });
    expect(installedModules(host)).toEqual(['markdown@2']);
  });

  it('exchanges the provider of a Service in one commit', async () => {
    const Search = service<string>('delivery/search');
    const provider = (name: string) =>
      definePlugin({ name, provides: { search: Search }, setup: () => ({ search: name }) });
    const page = definePlugin({ name: 'page', requires: { search: Search }, setup() {} });
    const { host, platform } = await runningPlatform({
      modules: { 'old@1': provider('old'), 'new@1': provider('new') },
    });
    platform.select(build('old'), build('new'));
    await platform.deliver({ install: ['old'] });
    await change(host, install('page', { plugin: page }));
    await platform.deliver({ install: ['new'], remove: ['old'] });
    expect(host.use(Search, (search) => search)).toBe('new');
  });

  it('does not install what it is told to remove', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(build('markdown'), build('legacy'));
    await platform.deliver({ install: ['legacy'] });
    platform.select(build('legacy', '2'), build('unused'));
    await platform.deliver({ event: 'startup', remove: ['legacy', 'unused'] });
    expect(installedModules(host)).toEqual(['markdown@1']);
  });

  it('previews all of this without calling the application', async () => {
    const load = vi.fn();
    const authorize = vi.fn();
    const { platform } = await runningPlatform({ load, authorize });
    const parser = build('parser', '1', { dependencies: { grammar: '^2.0.0' } });
    const markdown = build('markdown', '1', { dependencies: { parser: '^2.0.0' } });
    platform.select(parser, markdown);
    expect(platform.preview({ install: ['markdown'] })).toEqual({
      changes: [
        { name: 'parser', kind: 'installed', artifact: expect.objectContaining({ revision: '1' }) },
        {
          name: 'markdown',
          kind: 'installed',
          artifact: expect.objectContaining({ revision: '1' }),
        },
      ],
      problems: [
        { name: 'parser', dependency: 'grammar', range: '^2.0.0', version: undefined },
        { name: 'markdown', dependency: 'parser', range: '^2.0.0', version: '1.0.0' },
      ],
    });
    expect(load).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });
});

describe('dependencies', () => {
  it('refuses to take one away from an installed Plugin', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(
      build('parser'),
      build('markdown', '1', { dependencies: { parser: '^1.0.0' } }),
    );
    await platform.deliver({ event: 'startup' });
    platform.select(build('parser', '2'));
    const refusal = {
      code: 'DEPENDENCY_UNSATISFIED',
      details: { installations: ['extensions/markdown'] },
    };
    await expect(platform.deliver({ remove: ['parser'] })).rejects.toMatchObject(refusal);
    await expect(platform.deliver({ install: ['parser'] })).rejects.toMatchObject(refusal);
    expect(installedModules(host)).toEqual(['parser@1', 'markdown@1']);

    platform.select(build('markdown', '2', { dependencies: { parser: '^2.0.0' } }));
    await platform.deliver({ install: ['parser', 'markdown'] });
    expect(installedModules(host)).toEqual(['parser@2', 'markdown@2']);
    await platform.deliver({ remove: ['parser', 'markdown'] });
    expect(installedModules(host)).toEqual([]);
  });

  it('does not refuse a delivery for a problem elsewhere', async () => {
    const { host, platform } = await runningPlatform();
    platform.select(
      build('parser'),
      build('markdown', '1', { dependencies: { parser: '^1.0.0' } }),
      build('theme', '1', { activation: [] }),
    );
    await platform.deliver({ event: 'startup' });
    platform.deselect('parser');
    await change(host, remove('extensions/parser'));
    await platform.deliver({ install: ['theme'] });
    expect(installedModules(host)).toEqual(['markdown@1', 'theme@1']);
  });

  it('refuses a name for which no Artifact is selected', async () => {
    const { platform } = await runningPlatform();
    platform.select(build('markdown'));
    platform.deselect('markdown');
    expect(() => platform.preview({ install: ['markdown'] })).toThrow(
      expect.objectContaining({ code: 'ARTIFACT_NOT_SELECTED' }),
    );
  });
});

it('shares a Host with the application and with other Platforms', async () => {
  const plugin = { name: 'page', setup() {} };
  const host = await runningHost([
    install('page', { plugin, origin: { platform: 'extensions' } }),
    install('extensions/page', { plugin, origin: { manifest: { name: 'page' } } }),
    install('copy', { plugin, origin: { revision: '1', manifest: defineManifest(dark.manifest) } }),
  ]);
  const { platform: extensions } = await runningPlatform({ host });
  const { platform: themes } = await runningPlatform({ host, id: 'themes' });
  for (const platform of [extensions, themes]) platform.select(dark);
  await extensions.deliver({ event: 'startup' });
  await themes.deliver({ event: 'startup' });
  await extensions.deliver({ remove: ['page', 'dark'] });
  const ids = host.diagnostics.get().installations.map(({ id }) => id);
  expect(ids).toEqual(['page', 'extensions/page', 'copy', 'themes/dark']);
  expect(extensions.diagnostics.get()).toMatchObject([{ name: 'dark', installed: undefined }]);
});
