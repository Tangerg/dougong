import { relative } from "node:path";

// The same files `pnpm lint` checks.
const linted = /^(?:packages|examples|tooling)\/.+\.(?:ts|mts|mjs)$/u;

const argumentsFor = (files) => files.map((file) => JSON.stringify(file)).join(" ");

// One task list per commit: no two commands rewrite a staged file concurrently, and Prettier
// formats lint fixes after they are applied.
export default {
  "*": (files) => {
    const code = files.filter((file) => linted.test(relative(process.cwd(), file)));
    return [
      ...(code.length
        ? [`oxlint --tsconfig=tsconfig.base.json --fix --deny-warnings ${argumentsFor(code)}`]
        : []),
      `prettier --write --ignore-unknown ${argumentsFor(files)}`,
    ];
  },
};
