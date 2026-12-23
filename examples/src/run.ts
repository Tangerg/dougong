// Runs every example and compares what it prints with the comment at its end.
import { equal } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const examples = readdirSync(import.meta.dirname).filter((file) => /^\d/.test(file));
for (const file of examples.toSorted()) {
  const path = join(import.meta.dirname, file);
  const output = execFileSync(process.execPath, [path], { encoding: 'utf8' });
  console.log(`\n${file}\n${output.trimEnd()}`);
  const [, promised = ''] = readFileSync(path, 'utf8').split('// Output:\n');
  equal(output, promised.replaceAll(/^\/\/ /gm, ''), `${file} prints something else`);
}
