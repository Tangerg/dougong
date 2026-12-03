export default {
  "*": [
    "oxlint --tsconfig=tsconfig.base.json --fix --deny-warnings --no-error-on-unmatched-pattern",
    "prettier --write --ignore-unknown",
  ],
};
