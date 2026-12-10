import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { publishedDirectories } from "../packages.mjs";

const workspace = new URL("../../", import.meta.url);

function read(path) {
  return readFileSync(new URL(path, workspace), "utf8");
}

it("links workspace and published package READMEs to the upgrade guide", () => {
  const entries = [
    ["README.md", "./docs/guide/upgrading.md"],
    ["README.en.md", "./docs/en/guide/upgrading.md"],
    ...publishedDirectories.map((directory) => [
      `${directory}/README.md`,
      "https://tangerg.github.io/dougong/en/guide/upgrading",
    ]),
  ];
  for (const [file, target] of entries) {
    const source = read(file);
    expect(source).toContain(`](${target})`);
  }
});

it.each(["docs/", "docs/en/"])("%s indexes every documented migration and release", (directory) => {
  const releases = readdirSync(new URL(`${directory}reference/`, workspace)).filter((file) =>
    /^release-.*\.md$/.test(file),
  );
  expect(releases).toHaveLength(2);
  const expected = [
    ...readdirSync(new URL(`${directory}guide/`, workspace))
      .filter((file) => /^migrating-to-.*\.md$/.test(file))
      .map((file) => `./${file}`),
    ...releases.map((file) => `../reference/${file}`),
    `https://github.com/Tangerg/dougong/blob/v0.17.0/${directory}guide/upgrading.md`,
    "https://github.com/Tangerg/dougong/tags",
  ];
  const links = [...read(`${directory}guide/upgrading.md`).matchAll(/\]\(([^)]+)\)/g)].map(
    ([, target]) => target,
  );
  expect(links.sort()).toEqual(expected.sort());
});
