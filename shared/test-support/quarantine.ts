import type { Host } from 'dougong';

// Subscribe before unblocking late work. The Host seals its views after the final notification.
export async function whenQuarantineRetains(host: Host, installations: readonly string[]) {
  const reached = Promise.withResolvers<void>();
  using _subscription = host.instances.subscribe(() => {
    const retained = host.instances.get();
    if (
      host.status === 'quarantined'
      && retained.length === installations.length
      && retained.every((entry, index) => entry.installation === installations[index])
    )
      reached.resolve();
  });
  await reached.promise;
}
