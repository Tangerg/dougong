// Generated from tooling/internal/disposal-runtime.ts. Run pnpm generate:internal.
if (typeof Promise.withResolvers !== "function") {
  throw new Error("Unsupported JavaScript runtime: Promise.withResolvers is required");
}

export const disposeSymbol: typeof Symbol.dispose = (Symbol.dispose ??
  Symbol.for("Symbol.dispose")) as typeof Symbol.dispose;
export const asyncDisposeSymbol: typeof Symbol.asyncDispose = (Symbol.asyncDispose ??
  Symbol.for("Symbol.asyncDispose")) as typeof Symbol.asyncDispose;
