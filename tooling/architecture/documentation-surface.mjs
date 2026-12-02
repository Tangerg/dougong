import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import typescript from "typescript";
import {
  createMarkdownRenderer,
  disposeMdItInstance,
  resolveConfig as resolveDocumentationConfiguration,
} from "vitepress";
import { resolveConfig as resolveTestConfiguration } from "vitest/node";
import { coverageDocumentationFailures, sidebarRoutes } from "./configuration-surface.mjs";
import { errorDocumentationFailures, sourceErrorCodes } from "./error-code-surface.mjs";
import { documentationTarget, MarkdownDocument } from "./markdown-document.mjs";
import { architectureRules, sourceExtensions } from "./rules.mjs";
import { retiredVocabulary } from "./vocabulary.mjs";
import { publishedDirectories } from "../packages.mjs";

const retiredIdentifiers = new Set(retiredVocabulary);
const GUARD_PAGES = ["docs/reference/guards.md", "docs/en/reference/guards.md"];

const PUBLIC_DOCUMENTATION = {
  "@dougongjs/reactive": [
    ["Chinese", ["docs/guide/reactive.md"]],
    ["English", ["docs/en/guide/reactive.md"]],
  ],
  dougong: [
    ["Chinese", ["docs/reference/core-api.md", "docs/reference/errors.md"]],
    ["English", ["docs/en/reference/core-api.md", "docs/en/reference/errors.md"]],
  ],
  "dougong/advanced": [
    ["Chinese", ["docs/reference/core-api.md"]],
    ["English", ["docs/en/reference/core-api.md"]],
  ],
  "@dougongjs/platform": [
    ["Chinese", ["docs/reference/platform.md", "docs/reference/errors.md"]],
    ["English", ["docs/en/reference/platform.md", "docs/en/reference/errors.md"]],
  ],
};

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Documentation must agree with the source error codes, its own navigation, the architecture
// rules, the coverage floors and every public export of the built packages.
export async function inspectDocumentation(surfaces) {
  const failures = [];
  const sourceConfiguration = typescript.getParsedCommandLineOfConfigFile(
    "tsconfig.base.json",
    { noEmit: true },
    {
      ...typescript.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new TypeError(typescript.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  if (!sourceConfiguration || sourceConfiguration.errors.length)
    throw new TypeError("Cannot read the source compiler configuration");
  const sourceProgram = typescript.createProgram(
    ["packages/dougong/src", "packages/platform/src"].flatMap((directory) =>
      globSync(`${directory}/**/*.{${sourceExtensions.join(",")}}`),
    ),
    sourceConfiguration.options,
  );
  const sourceCodes = sourceErrorCodes(
    sourceProgram,
    "packages/dougong/src/index.ts",
    "DougongError",
  );
  // Check all pages so retired error codes cannot survive outside the canonical reference table.
  const MARKDOWN_FILES = [
    ...globSync("docs/**/*.md"),
    ...globSync("packages/*/README.md"),
    "examples/README.md",
    "README.md",
    "README.en.md",
  ];

  const documentationConfiguration = await resolveDocumentationConfiguration(
    resolve("docs"),
    "build",
    "production",
  );
  const renderer = await createMarkdownRenderer(
    documentationConfiguration.srcDir,
    documentationConfiguration.markdown,
    documentationConfiguration.site.base,
    documentationConfiguration.logger,
    documentationConfiguration.publicDir,
  );
  const documents = new Map(
    MARKDOWN_FILES.filter((path) => !path.includes(".vitepress")).map((path) => [
      path,
      new MarkdownDocument(renderer, readFileSync(path, "utf8"), {
        path: resolve(path),
        relativePath: relative(documentationConfiguration.srcDir, resolve(path)),
      }),
    ]),
  );

  // Derive navigation from Markdown pages so a second inventory cannot silently drift.
  for (const locale of [
    {
      key: "root",
      name: "Chinese",
      prefix: "",
      home: "docs/index.md",
      pages: ["docs/guide/*.md", "docs/reference/*.md", "docs/examples.md"],
    },
    {
      key: "en",
      name: "English",
      prefix: "en/",
      home: "docs/en/index.md",
      pages: ["docs/en/guide/*.md", "docs/en/reference/*.md", "docs/en/examples.md"],
    },
  ]) {
    const expected = new Set(
      locale.pages
        .flatMap((pattern) => globSync(pattern))
        .map((file) => `/${file.slice("docs/".length, -".md".length)}`),
    );
    const configuration = documentationConfiguration.site.locales[locale.key].themeConfig;
    const configuredSidebar =
      configuration?.sidebar ?? documentationConfiguration.site.themeConfig.sidebar;
    const sidebar = new Set();
    for (const route of expected) {
      const routes = sidebarRoutes(configuredSidebar, route);
      if (!routes.has(route)) failures.push(`${locale.name} sidebar: omits '${route}'`);
      for (const target of routes) sidebar.add(target);
    }
    const homepage = new Set(
      documents
        .get(locale.home)
        .links()
        .map(({ target }) => documentationTarget(locale.home, target))
        .filter((target) => target?.startsWith("/docs/"))
        .map((target) => target.slice("/docs".length, -".md".length)),
    );
    for (const [surface, routes] of [
      ["sidebar", sidebar],
      ["homepage", homepage],
    ]) {
      for (const route of expected) {
        if (surface === "homepage" && !routes.has(route))
          failures.push(`${locale.name} ${surface}: omits '${route}'`);
      }
      for (const route of routes) {
        if (
          (route.startsWith(`/${locale.prefix}guide/`) ||
            route.startsWith(`/${locale.prefix}reference/`) ||
            route === `/${locale.prefix}examples`) &&
          !expected.has(route)
        )
          failures.push(`${locale.name} ${surface}: stale route '${route}'`);
      }
    }
  }

  const retiredDocumentationPatterns = [...retiredIdentifiers].map((term) => [
    term,
    new RegExp(`(?<![\\w$-])${escapeRegExp(term)}(?![\\w$-])`),
  ]);

  for (const [documentPath, document] of documents) {
    const code = document.codeFragments().join("\n");
    for (const [term, pattern] of retiredDocumentationPatterns) {
      if (pattern.test(code)) failures.push(`${documentPath}: uses retired code term '${term}'`);
    }
    for (const failure of errorDocumentationFailures(documentPath, document, sourceCodes))
      failures.push(`${documentPath}: ${failure}`);
  }

  for (const page of GUARD_PAGES) {
    const documented = new Set(
      documents
        .get(page)
        .tableRows()
        .flatMap((row) => row[0]?.codes ?? []),
    );
    for (const id of architectureRules)
      if (!documented.has(id))
        failures.push(`${page}: architecture rule '${id}' is not documented`);
    for (const id of documented)
      if (!architectureRules.has(id)) failures.push(`${page}: obsolete architecture rule '${id}'`);
  }

  const testConfiguration = await resolveTestConfiguration();
  for (const directory of publishedDirectories) {
    for (const page of GUARD_PAGES) {
      for (const failure of coverageDocumentationFailures(
        testConfiguration.test.coverage.thresholds,
        directory,
        documents.get(page),
      ))
        failures.push(`${page}: ${failure}`);
    }
  }
  for (const [packageName, languages] of Object.entries(PUBLIC_DOCUMENTATION)) {
    const surface = surfaces.get(packageName);
    if (!surface) continue;
    const exported = [...surface.values, ...surface.types];
    for (const [language, documentPaths] of languages) {
      const documented = new Set(
        documentPaths.flatMap((documentPath) =>
          documents
            .get(documentPath)
            .codeFragments()
            .flatMap((code) => [...code.matchAll(/[$A-Z_a-z][$\w]*/g)].map(([name]) => name)),
        ),
      );
      for (const name of exported) {
        if (!documented.has(name)) {
          failures.push(`${packageName}: ${language} documentation omits public export '${name}'`);
        }
      }
    }
  }
  disposeMdItInstance();
  return { failures, errorCodes: sourceCodes.size };
}
