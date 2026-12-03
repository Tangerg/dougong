import { afterAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMarkdownRenderer,
  disposeMdItInstance,
  resolveConfig as resolveDocumentationConfiguration,
} from "vitepress";
import { sidebarRoutes } from "../architecture/configuration-surface.mjs";
import { documentationTarget, MarkdownDocument } from "../architecture/markdown-document.mjs";
import { publicDocumentationFailures } from "../architecture/documentation-surface.mjs";

const renderer = await createMarkdownRenderer("docs");
afterAll(() => disposeMdItInstance());

it("requires documentation for every built public entrypoint in both languages", () => {
  const surfaces = new Map([
    ["dougong/undocumented", { values: ["newExport"], types: [] }],
    ["dougong/advanced", { values: ["SnapshotPublisher", "undocumentedExport"], types: [] }],
  ]);
  const documents = new Map(
    ["docs/reference/core-api.md", "docs/en/reference/core-api.md"].map((file) => [
      file,
      new MarkdownDocument(renderer, readFileSync(file, "utf8"), {}),
    ]),
  );
  expect(publicDocumentationFailures(surfaces, documents)).toEqual([
    "dougong/undocumented: no public documentation pages assigned",
    "dougong/advanced: Chinese documentation omits public export 'undocumentedExport'",
    "dougong/advanced: English documentation omits public export 'undocumentedExport'",
  ]);
});

it("resolves site-root and relative Markdown links to the same document", () => {
  for (const target of [
    "./guide/platform.md",
    "/guide/platform.md",
    "/guide/platform?from=home#activation",
  ])
    expect(documentationTarget("docs/index.md", target)).toBe("/docs/guide/platform.md");
  expect(documentationTarget("docs/en/index.md", "./guide/platform.md")).toBe(
    "/docs/en/guide/platform.md",
  );
  expect(documentationTarget("docs/reference/errors.md", "#failure")).toBe(
    "/docs/reference/errors.md",
  );
  expect(
    documentationTarget("docs/index.md", "https://example.test/guide/platform.md"),
  ).toBeUndefined();
});

it("checks the resolved sidebar rather than unused link declarations", async () => {
  const root = mkdtempSync(join(tmpdir(), "dougong-navigation-"));
  try {
    const directory = join(root, ".vitepress");
    mkdirSync(directory);
    writeFileSync(
      join(directory, "config.mts"),
      `
      const unused = () => [{ text: "Guide", link: "/guide/start" }];
      export default { locales: {
        root: { lang: "zh-CN", themeConfig: { sidebar: [] } },
        en: { lang: "en", themeConfig: { sidebar: [] } }
      } };
    `,
    );
    const configuration = await resolveDocumentationConfiguration(root, "build", "production");
    for (const locale of ["root", "en"]) {
      const sidebar = configuration.site.locales[locale].themeConfig.sidebar;
      expect(sidebarRoutes(sidebar, "/guide/start").has("/guide/start")).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("selects the applicable sidebar and honors nested link bases", () => {
  const sidebar = {
    "/guide/": { base: "/guide/", items: [{ link: "start" }] },
    "/guide/advanced/": [{ base: "/guide/advanced/", items: [{ link: "/ownership.md#rules" }] }],
  };
  expect([...sidebarRoutes(sidebar, "/guide/start")]).toEqual(["/guide/start"]);
  expect([...sidebarRoutes(sidebar, "/guide/advanced/ownership")]).toEqual([
    "/guide/advanced/ownership",
  ]);
  expect([...sidebarRoutes(sidebar, "/reference/core")]).toEqual([]);
});
