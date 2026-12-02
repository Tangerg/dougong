// Shipped and example runtime code lives under each workspace's src directory.
const runtimeSource = /^(?:packages\/[^/]+|examples)\/src\//;

export function inspectModuleImport(
  { node, specifier, builtin, target },
  { file, owner },
  publicImports,
  report,
) {
  if (specifier.startsWith(".") && !/\.(?:js|mjs|cjs|json)$/.test(specifier))
    report(
      "modules.esm",
      "relative source imports require explicit runtime extensions for NodeNext consumers",
      node,
    );
  if (owner.package !== "examples" && builtin)
    report("runtime.portable", "runtime libraries cannot import Node built-ins", node);
  if (owner.package === "reactive" && !specifier.startsWith("."))
    report("reactive.independent", "reactive must have zero external imports", node);
  if (!target) return;
  if (
    runtimeSource.test(file) &&
    !runtimeSource.test(target) &&
    !target.split("/").includes("node_modules")
  )
    report(
      "ownership.module",
      `runtime source cannot import a non-runtime workspace file: ${target}`,
      node,
    );
  const targetPackage = target.startsWith("examples/")
    ? "examples"
    : /^packages\/([^/]+)\//.exec(target)?.[1];
  if (targetPackage && owner.package !== targetPackage && !publicImports.has(specifier))
    report("exports.public", "cross-package references must use a formal public entrypoint", node);
}
