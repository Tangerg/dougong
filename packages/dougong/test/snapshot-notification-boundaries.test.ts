import { afterEach, describe, expect, it, vi } from "vitest";
import { batchSnapshotNotifications, SnapshotPublisher } from "../src/advanced";

const NOTIFICATION_CHAIN_LENGTH = 4096;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("snapshot notification error boundaries", () => {
  it.each([new Error("operation failed"), undefined])(
    "reports subscriber failures to their publisher without replacing the operation failure (%s)",
    (operationFailure) => {
      const subscriberFailure = new Error("subscriber failed");
      const report = vi.fn<(error: unknown) => void>();
      using publisher = new SnapshotPublisher(() => 0, report);
      publisher.view.subscribe(() => {
        throw subscriberFailure;
      });
      const sibling = vi.fn<() => void>();
      publisher.view.subscribe(sibling);

      const failure = captureError(() =>
        batchSnapshotNotifications(() => {
          publisher.invalidate();
          expect(sibling).not.toHaveBeenCalled();
          throw operationFailure;
        }),
      );

      expect(failure).toBe(operationFailure);
      expect(sibling).toHaveBeenCalledOnce();
      expect(report).toHaveBeenCalledExactlyOnceWith(subscriberFailure);
    },
  );

  it("keeps reader failures at the operation boundary", () => {
    const readerFailure = new Error("reader failed");
    let failRead = false;
    const report = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => {
      if (failRead) throw readerFailure;
      return 0;
    }, report);
    failRead = true;

    const failure = captureError(() =>
      batchSnapshotNotifications(() => {
        publisher.invalidate();
        publisher.view.get();
      }),
    );

    failRead = false;
    expect(failure).toBe(readerFailure);
    expect(report).not.toHaveBeenCalled();
    expect(publisher.view.get()).toBe(0);
  });

  it("surfaces a failing reporter as an uncaught error instead of failing the operation", () => {
    const subscriberFailure = new Error("subscriber failed");
    const reporterFailure = new Error("reporter failed");
    const uncaught: Array<() => void> = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => {
      uncaught.push(callback);
    });
    using publisher = new SnapshotPublisher(
      () => 0,
      () => {
        throw reporterFailure;
      },
    );
    publisher.view.subscribe(() => {
      throw subscriberFailure;
    });

    expect(() => batchSnapshotNotifications(() => publisher.invalidate())).not.toThrow();
    expect(uncaught).toHaveLength(1);
    expect(captureError(uncaught[0]!)).toEqual(
      new AggregateError([subscriberFailure, reporterFailure], "Snapshot error reporting failed"),
    );
  });

  it("drains notifications raised by subscribers and reporters in order", () => {
    const order: string[] = [];
    using reentered = new SnapshotPublisher(
      () => 0,
      () => undefined,
    );
    reentered.view.subscribe(() => {
      order.push("reentered");
    });
    using publisher = new SnapshotPublisher(
      () => 0,
      () => {
        order.push("reported");
        reentered.invalidate();
      },
    );
    publisher.view.subscribe(() => {
      order.push("first");
      throw new Error("subscriber failed");
    });
    publisher.view.subscribe(() => {
      order.push("second");
    });

    batchSnapshotNotifications(() => publisher.invalidate());

    expect(order).toEqual(["first", "reported", "second", "reentered"]);
  });

  it("delivers a deep reentrant chain without recursively entering the subscriber", () => {
    let notifications = 0;
    using publisher = new SnapshotPublisher(
      () => notifications,
      () => undefined,
    );
    publisher.view.subscribe(() => {
      notifications++;
      if (notifications < NOTIFICATION_CHAIN_LENGTH) publisher.invalidate();
    });

    batchSnapshotNotifications(() => publisher.invalidate());

    expect(notifications).toBe(NOTIFICATION_CHAIN_LENGTH);
  });

  it.each(["subscription", "publisher"] as const)(
    "cancels owned notifications when their %s is disposed before delivery",
    (disposed) => {
      using publisher = new SnapshotPublisher(
        () => 0,
        () => undefined,
      );
      const listener = vi.fn<() => void>();
      using subscription = publisher.view.subscribe(listener);

      batchSnapshotNotifications(() => {
        publisher.invalidate();
        if (disposed === "subscription") subscription[Symbol.dispose]();
        else publisher[Symbol.dispose]();
      });

      expect(listener).not.toHaveBeenCalled();
    },
  );
});

function captureError(operation: () => void) {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}
