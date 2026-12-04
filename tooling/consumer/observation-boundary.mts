import { createPlatform, memoryLoader } from "@dougongjs/platform";
import { asyncDisposeSymbol, createHost, disposeSymbol, RecordedFailure } from "dougong";
import { batchSnapshotNotifications, SnapshotPublisher } from "dougong/advanced";

// A foreign publisher's observer failure stays with that publisher's reporter and cannot change
// the committed outcome of the Host operation that delivered its notification.
export async function verifyObservationBoundary() {
  const observerFailure = new Error("Packed failure \uD800A😀\uDC00".repeat(5000));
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
    const platformFailure = new Error("Packed Platform observer failed");
    const platform = createPlatform({
      id: "packed-reporting",
      host,
      apiVersion: "1.0.0",
      load: memoryLoader([]),
    });
    platform.diagnostics.subscribe(() => {
      if (platform.status === "disposed") throw platformFailure;
    });
    await platform[asyncDisposeSymbol]();
    if (
      hostFailures.length !== 1 ||
      hostFailures[0] !== platformFailure ||
      foreignFailures.length !== 2 ||
      foreignFailures.some((failure) => failure !== observerFailure)
    ) {
      throw new Error("Packed notification reporting did not stay with its publisher");
    }
    const snapshot = RecordedFailure.capture(foreignFailures[0]);
    if (
      !snapshot.truncated ||
      !snapshot.message.length ||
      snapshot.message.length >= observerFailure.message.length ||
      snapshot.message !== observerFailure.message.slice(0, snapshot.message.length)
    ) {
      throw new Error("Packed diagnostic capture lost the original UTF-16 prefix");
    }
  } finally {
    subscription[disposeSymbol]();
    publisher[disposeSymbol]();
    await host[asyncDisposeSymbol]();
  }
}
