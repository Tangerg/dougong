#!/usr/bin/env node

// The reference has to name everything a package exports, and exactly the error codes that exist.
import { globSync, readFileSync } from 'node:fs';
import { entrypointNames, publishedDirectories, readManifest } from './packages.mjs';

const pages = {
  'packages/reactive': 'guide/reactive.md',
  'packages/dougong': 'reference/core-api.md',
  'packages/platform': 'guide/platform.md',
};
const failures = [];
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const matches = (text, pattern) => new Set(Array.from(text.matchAll(pattern), ([, name]) => name));

const exported = new Map();
const codes = new Set();
for (const directory of publishedDirectories) {
  const names = entrypointNames(readManifest(directory)).flatMap((entry) => {
    const source = read(`${directory}/src/${entry}.ts`);
    const lists = Array.from(
      source.matchAll(/^export (?:type )?\{([^}]*)\}/gm),
      ([, list]) => list,
    );
    const listed = lists.flatMap((list) => list.match(/\w+(?=\s*(?:,|$))/g) ?? []);
    return [...listed, ...matches(source, /^export (?:function|interface|type) (\w+)/gm)];
  });
  exported.set(directory, names);
  for (const file of globSync(`${directory}/src/**/*.ts`))
    for (const code of matches(read(file), /'([A-Z]+(?:_[A-Z]+)+)'/g)) codes.add(code);
}

for (const locale of ['docs/', 'docs/en/']) {
  for (const [directory, names] of exported) {
    const words = new Set(read(locale + pages[directory]).match(/\w+/g));
    for (const name of names)
      if (!words.has(name)) failures.push(`${locale}${pages[directory]} does not mention ${name}`);
  }
  const documented = matches(read(`${locale}reference/errors.md`), /^\| `([A-Z_]+)` \|/gm);
  for (const code of codes.symmetricDifference(documented))
    failures.push(`${locale}reference/errors.md and the source disagree about ${code}`);
}

if (failures.length) throw new Error(`Documentation is out of date:\n${failures.join('\n')}`);
console.log(`Documentation covers ${codes.size} error codes and every export.`);
