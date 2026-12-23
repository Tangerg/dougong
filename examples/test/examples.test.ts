import { DougongError } from 'dougong';
import { beforeAll, describe, expect, it } from 'vitest';
import { expectFailure } from '../src/example';
import { runAllExamples } from '../src/suite';

describe('the learning path', () => {
  it('propagates unexpected failures and rejects accidental success in failure demonstrations', async () => {
    const unrelated = new DougongError('HOST_QUARANTINED', 'cleanup failed');
    await expect(expectFailure('TRANSITION_FAILED', () => Promise.reject(unrelated))).rejects.toBe(
      unrelated,
    );
    await expect(expectFailure('MODULE_LOAD_FAILED', () => undefined)).rejects.toThrow(
      'Expected the example operation to fail with MODULE_LOAD_FAILED',
    );
  });

  let results: Awaited<ReturnType<typeof runAllExamples>>;
  beforeAll(async () => {
    results = await runAllExamples();
  });

  it('teaches every concept exactly once and explains what each chapter observed', () => {
    const concepts = results.flatMap((result) => [...result.introduces]);
    expect(new Set(concepts).size).toBe(concepts.length);

    for (const result of results) {
      expect(result.introduces.length, `${result.id} must add something new`).toBeGreaterThan(0);
      expect(result.facts.length, `${result.id} must explain what it observed`).toBeGreaterThan(1);
    }
  });

  it("keeps each chapter's protected semantics observable", () => {
    const facts = new Map(results.map((result) => [result.id, result.facts.join('\n')]));

    expect(facts.get('03')).toContain('cancel:session-watcher → close:session');
    expect(facts.get('03')).toContain('cancel:editor-watcher → close:window → close:index');

    expect(facts.get('04')).toContain('produced 1 rebuild, not two');
    expect(facts.get('04')).toContain('2 opened, 2 closed');

    expect(facts.get('05')).toContain("configuration schema 'unavailable', with 0 setup calls");
    expect(facts.get('05')).toContain('capacity must be a positive integer');
    expect(facts.get('05')).toContain('capacity 128 → 128');
    expect(facts.get('05')).toContain('started 1 time and was released 1 time');
    expect(facts.get('05')).toContain('AUDIT published = false');

    expect(facts.get('06')).toContain('ALPHA_STORE available = false');
    expect(facts.get('06')).toContain('/beta kept serving version 2');

    expect(facts.get('07')).toContain('tasks 1 → 0, with the plugin still active');
    expect(facts.get('07')).toContain('and 0 commit notifications');
    expect(facts.get('07')).toContain("the Host is 'stopped' with 2 declarations and 0 Instances");

    expect(facts.get('08')).toContain(
      'ExtensionPoint held 0 executable commands; loading published 1',
    );

    expect(facts.get('08')).toContain(
      "Action 'remote.run' supplied the title 'Run remote command' and the contribution 'remote.run' from Installation 'platform:commands/examples.platform.remote-command'; its event 'command:remote.run' loaded the Artifact",
    );

    expect(facts.get('09')).toContain(
      'Replacing playback aborted 1 late playback completion before it could publish a track',
    );

    expect(facts.get('09')).not.toContain('remote:superseded');

    expect(facts.get('10')).toContain("panel now 'Files'");
    expect(facts.get('10')).toContain('its panel view reports LIFETIME_DISPOSED');
    expect(facts.get('11')).toContain('The missing module caused MODULE_LOAD_FAILED');
    expect(facts.get('11')).toContain("running service remained 'hello-v1'");

    expect(facts.get('12')).toContain(
      'Affected Registrations were examples.hot-module-replacement.outline, examples.hot-module-replacement.search',
    );
    expect(facts.get('12')).toContain('saw 1 committed snapshot for two Registration updates');
  });
});
