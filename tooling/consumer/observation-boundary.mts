import { asyncDisposeSymbol, createHost, disposeSymbol } from "dougong";
import { batchSnapshotNotifications, SnapshotPublisher } from "dougong/advanced";

// A foreign publisher's observer failure stays with that publisher's reporter and cannot change
// the committed outcome of the Host operation that delivered its notification.
export async function verifyObservationBoundary() {
  const observerFailure = new Error("Packed snapshot observer failed");
  const hostFailures: unknown[] = [];
  const foreignFailures: unknown[] = [];
  const publisher = new SnapshotPublisher(
    () => 1,
    (error) => {
      foreignFailures.push(error);
    },
  );
  publisher.view.subscribe(() => {
    throw observerFailure;
  });
  const host = createHost({
    onError: (error) => {
      hostFailures.push(error);
    },
  });
  let observed = false;
  const subscription = host.diagnostics.subscribe(() => {
    if (!observed && host.status === "running") {
      observed = true;
      publisher.invalidate();
    }
  });
  try {
    const receipt = await host.start();
    if (!observed || host.status !== "running" || receipt.stateRevision !== host.stateRevision) {
      throw new Error("Packed observation changed the committed Host outcome");
    }
    batchSnapshotNotifications(() => publisher.invalidate());
    if (
      hostFailures.length !== 0 ||
      foreignFailures.length !== 2 ||
      foreignFailures.some((failure) => failure !== observerFailure)
    ) {
      throw new Error("Packed notification reporting did not stay with its publisher");
    }
  } finally {
    subscription[disposeSymbol]();
    publisher[disposeSymbol]();
    await host[asyncDisposeSymbol]();
  }
}
