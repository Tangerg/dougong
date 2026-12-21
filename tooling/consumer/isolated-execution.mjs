import { readFileSync } from 'node:fs';
import { createContext, runInContext, SourceTextModule } from 'node:vm';

// Load the installed ESM files verbatim. A consumer bundler could silently provide missing APIs.
const context = createContext(Object.create(null));
runInContext('delete globalThis.console; delete globalThis.WebAssembly', context);
const modules = new Map();
function load(identifier) {
  if (!modules.has(identifier)) {
    const code = readFileSync(new URL(identifier), 'utf8');
    modules.set(identifier, new SourceTextModule(code, { context, identifier }));
  }
  return modules.get(identifier);
}

const application = load(new URL('./output/application.mjs', import.meta.url).href);
await application.link((specifier, parent) =>
  load(import.meta.resolve(specifier, parent.identifier)),
);
await application.evaluate();
console.log('Packed consumer OK: five entry points as native modules in an isolated ES realm');
