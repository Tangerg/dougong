// WebKit has no disposal symbols. Node.js does not let go of its own, so this hides them.
const {
  dispose: _dispose,
  asyncDispose: _asyncDispose,
  ...properties
} = Object.getOwnPropertyDescriptors(Symbol);
globalThis.Symbol = Object.defineProperties(Symbol.bind(undefined), properties);
if (Symbol.dispose || Symbol.asyncDispose) throw new Error('The disposal symbols are still there');
await import('./application.mjs');
