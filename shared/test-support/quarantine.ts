import type { Host } from "dougong";

// Subscribe before unblocking late work. The Host seals diagnostics after the final notification.
export async function whenQuarantineRetains(host: Host, installations: readonly string[]) {
  const reached = Promise.withResolvers<void>();
  using _subscription = host.diagnostics.subscribe(() => {
    const { status, unresolved } = host.diagnostics.get();
    if (
      status === "quarantined" &&
      unresolved.length === installations.length &&
      unresolved.every((entry, index) => entry.installation === installations[index])
    )
      reached.resolve();
  });
  await reached.promise;
}
