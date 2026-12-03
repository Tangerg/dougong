export function inspectModuleImport(
  { node, specifier, builtin, target },
  sourcePackage,
  targetPackage,
  publicEntries,
  report,
) {
  const runtimeExtension =
    sourcePackage === "examples" ? /\.(?:ts|js|mjs|cjs|json)$/ : /\.(?:js|mjs|cjs|json)$/;
  if (specifier.startsWith(".") && !runtimeExtension.test(specifier))
    report("modules.esm", "relative source imports require an explicit runtime extension", node);
  if (sourcePackage !== "examples" && builtin)
    report("runtime.portable", "runtime libraries cannot import Node built-ins", node);
  if (sourcePackage === "reactive" && !specifier.startsWith("."))
    report("reactive.independent", "reactive must have zero external imports", node);
  if (!target) return;
  if (!targetPackage && !target.split("/").includes("node_modules"))
    report(
      "ownership.module",
      `runtime source cannot import a non-runtime workspace file: ${target}`,
      node,
    );
  const publicFile = publicEntries.get(specifier);
  if (publicFile !== undefined && target !== publicFile) {
    report(
      "exports.public",
      `public entrypoint '${specifier}' must resolve to ${publicFile}, found ${target}`,
      node,
    );
  } else if (targetPackage && sourcePackage !== targetPackage && publicFile === undefined) {
    report("exports.public", "cross-package references must use a formal public entrypoint", node);
  }
}
