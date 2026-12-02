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
import { publishedDirectories, workspaceSourceEntrypoints } from "../packages.mjs";
import publicContract from "./public-api.json" with { type: "json" };

const retiredIdentifiers = new Set(retiredVocabulary);
const locales = [
  { key: "root", name: "Chinese", prefix: "" },
  { key: "en", name: "English", prefix: "en/" },
];
const guardPages = locales.map(({ prefix }) => `docs/${prefix}reference/guards.md`);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Documentation must agree with the source error codes, its own navigation, the architecture
// rules, the coverage floors and every public export of the built packages.
export async function inspectDocumentation(surfaces) {
  const failures = [];
  const sourceConfiguration = typescript.getParsedCommandLineOfConfigFile(
    "tsconfig.base.json",
    { noEmit: true, allowJs: true },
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
    publishedDirectories.flatMap((directory) =>
      globSync(`${directory}/src/**/*.{${sourceExtensions.join(",")}}`),
    ),
    sourceConfiguration.options,
  );
  const coreEntry = workspaceSourceEntrypoints(process.cwd()).get("dougong");
  if (!coreEntry) throw new TypeError("Cannot locate the Core source entrypoint for error checks");
  const sourceCodes = sourceErrorCodes(sourceProgram, coreEntry, "DougongError");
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
  for (const locale of locales) {
    const directory = `docs/${locale.prefix}`;
    const home = `${directory}index.md`;
    const expected = new Set(
      ["guide/*.md", "reference/*.md", "examples.md"]
        .flatMap((pattern) => globSync(directory + pattern))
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
        .get(home)
        .links()
        .map(({ target }) => documentationTarget(home, target))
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

  for (const page of guardPages) {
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
    for (const page of guardPages) {
      for (const failure of coverageDocumentationFailures(
        testConfiguration.test.coverage.thresholds,
        directory,
        documents.get(page),
      ))
        failures.push(`${page}: ${failure}`);
    }
  }
  failures.push(...publicDocumentationFailures(surfaces, documents));
  disposeMdItInstance();
  return { failures, errorCodes: sourceCodes.size };
}

export function publicDocumentationFailures(surfaces, documents) {
  const failures = [];
  for (const [specifier, surface] of surfaces) {
    const paths = publicContract[specifier]?.documentation;
    if (!paths?.length) {
      failures.push(`${specifier}: no public documentation pages assigned`);
      continue;
    }
    const exported = [...surface.values, ...surface.types];
    for (const { name, prefix } of locales) {
      const documented = new Set(
        paths.flatMap((path) => {
          const documentPath = `docs/${prefix}${path}`;
          const document = documents.get(documentPath);
          if (!document) {
            failures.push(`${specifier}: ${name} documentation page '${documentPath}' is missing`);
            return [];
          }
          return document
            .codeFragments()
            .flatMap((code) =>
              [...code.matchAll(/[$A-Z_a-z][$\w]*/g)].map(([identifier]) => identifier),
            );
        }),
      );
      for (const exportedName of exported) {
        if (!documented.has(exportedName)) {
          failures.push(
            `${specifier}: ${name} documentation omits public export '${exportedName}'`,
          );
        }
      }
    }
  }
  return failures;
}
