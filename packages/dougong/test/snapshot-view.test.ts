import { captureUnhandledErrors } from "../../../shared/test-support/unhandled-errors";
import { describe, expect, it, vi } from "vitest";
import { expectCollected } from "../../../shared/test-support/garbage";
import { batchSnapshotNotifications, SnapshotPublisher } from "../src/advanced";
import { RecordedFailure } from "../src/index";

const NOTIFICATION_CHAIN_LENGTH = 4096;

describe("SnapshotPublisher", () => {
  it("rejects an indirect read cycle and recovers once its source model is acyclic", () => {
    let circular = false;
    const first = new SnapshotPublisher(
      (): number => (circular ? second.view.get() : 0),
      () => undefined,
    );
    const second = new SnapshotPublisher(
      () => first.view.get() + 1,
      () => undefined,
    );
    circular = true;
    first.invalidate();
    second.invalidate();
    expect(() => second.view.get()).toThrow("Circular snapshot read");
    circular = false;
    expect(second.view.get()).toBe(1);
    first[Symbol.dispose]();
    second[Symbol.dispose]();
  });

  it("does not seal an unfinished reader as a terminal snapshot", () => {
    let value = 0;
    const publisher = new SnapshotPublisher(
      () => {
        if (value === 1) publisher[Symbol.dispose]();
        return value;
      },
      () => undefined,
    );
    value = 1;
    publisher.invalidate();
    expect(() => publisher.view.get()).toThrow(
      "Cannot dispose a snapshot publisher while its reader is running",
    );
    value = 2;
    expect(publisher.view.get()).toBe(2);
    publisher[Symbol.dispose]();
    value = 3;
    expect(publisher.view.get()).toBe(2);
  });

  it.each(["value", "error"])(
    "discards a superseded %s without relying on another subscriber to read",
    (outcome) => {
      let value = 0;
      const inputs: Array<number | undefined> = [];
      using publisher = new SnapshotPublisher<number>(
        (previous) => {
          inputs.push(previous);
          const current = value;
          if (current === 1) {
            value++;
            publisher.invalidate();
            if (outcome === "error") throw new Error("obsolete");
          }
          return current;
        },
        () => undefined,
      );
      value = 1;
      batchSnapshotNotifications(() => {
        publisher.invalidate();
        expect(publisher.view.get()).toBe(2);
      });
      expect(publisher.view.get()).toBe(2);
      expect(inputs).toEqual([undefined, 0, 0]);
    },
  );

  it("finishes materialization before delivering invalidations raised by its reader", () => {
    let value = 0;
    const publisher = new SnapshotPublisher(
      () => {
        const current = value;
        if (current === 1) {
          value = 2;
          publisher.invalidate();
        }
        return current;
      },
      () => undefined,
    );
    const seen: number[] = [];
    value = 1;
    publisher.invalidate();
    publisher.view.subscribe(() => seen.push(publisher.view.get()));
    expect(publisher.view.get()).toBe(2);
    expect(seen).toEqual([2]);
    expect(publisher.view.get()).toBe(2);
    publisher[Symbol.dispose]();
  });

  it("keeps reader failures at the operation boundary and the snapshot invalid", () => {
    const readerFailure = new Error("reader failed");
    let failRead = false;
    let value = 0;
    const report = vi.fn<(error: unknown) => void>();
    using publisher = new SnapshotPublisher(() => {
      if (failRead) throw readerFailure;
      return value;
    }, report);
    failRead = true;
    value = 1;

    const failure = captureError(() =>
      batchSnapshotNotifications(() => {
        publisher.invalidate();
        publisher.view.get();
      }),
    );

    failRead = false;
    expect(failure).toBe(readerFailure);
    expect(report).not.toHaveBeenCalled();
    expect(publisher.view.get()).toBe(1);
  });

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

  it("delivers notifications only when the outermost batch ends", () => {
    using publisher = new SnapshotPublisher(
      () => 0,
      () => undefined,
    );
    const listener = vi.fn<() => void>();
    publisher.view.subscribe(listener);
    batchSnapshotNotifications(() => {
      batchSnapshotNotifications(() => publisher.invalidate());
      expect(listener).not.toHaveBeenCalled();
    });
    expect(listener).toHaveBeenCalledOnce();
  });

  it("queues reentrant invalidations without reentering the subscriber", () => {
    let value = 0;
    const publisher = new SnapshotPublisher(
      () => value,
      () => undefined,
    );
    const trace: string[] = [];
    publisher.view.subscribe(() => {
      trace.push(`enter:${publisher.view.get()}`);
      if (value === 1) {
        value = 2;
        publisher.invalidate();
      }
      trace.push(`leave:${publisher.view.get()}`);
    });
    publisher.view.subscribe(() => trace.push(`other:${publisher.view.get()}`));
    value = 1;
    publisher.invalidate();
    expect(trace).toEqual(["enter:1", "leave:2", "other:2", "enter:2", "leave:2"]);
    publisher[Symbol.dispose]();
  });

  it("reports asynchronous subscribers without leaking their rejection", async () => {
    const report = vi.fn<(error: unknown) => void>();
    const publisher = new SnapshotPublisher(() => 0, report);
    const failure = new Error("asynchronous subscriber failed");
    const rejected = Promise.reject(failure);
    publisher.view.subscribe((() => rejected) as never);

    publisher.invalidate();

    expect(report).toHaveBeenCalledWith(new TypeError("Snapshot subscribers must be synchronous"));
    await expect(rejected).rejects.toBe(failure);
  });

  it("finishes notification and surfaces a failing error reporter as an independent failure", () => {
    using unhandled = captureUnhandledErrors();
    const subscriberFailure = new Error("subscriber failed");
    const reporterFailure = new Error("reporter failed");
    const publisher = new SnapshotPublisher(
      () => 0,
      () => {
        throw reporterFailure;
      },
    );
    const succeeding = vi.fn<() => void>();
    publisher.view.subscribe(() => {
      throw subscriberFailure;
    });
    publisher.view.subscribe(succeeding);

    publisher.invalidate();

    expect(unhandled.mock.calls.map(([error]) => error)).toEqual([
      new AggregateError([subscriberFailure, reporterFailure], "Snapshot error reporting failed"),
    ]);
    expect(succeeding).toHaveBeenCalledOnce();
  });

  it("rejects asynchronous error reporters without leaking their rejection", async () => {
    using unhandled = captureUnhandledErrors();
    const subscriberFailure = new Error("subscriber failed");
    const reporterFailure = new Error("asynchronous reporter failed");
    const rejected = Promise.reject(reporterFailure);
    const publisher = new SnapshotPublisher(() => 0, (() => rejected) as never);
    publisher.view.subscribe(() => {
      throw subscriberFailure;
    });

    publisher.invalidate();

    expect(unhandled.mock.calls.map(([error]) => error)).toEqual([
      new AggregateError(
        [subscriberFailure, new TypeError("Snapshot error reporters must be synchronous")],
        "Snapshot error reporting failed",
      ),
    ]);
    await expect(rejected).rejects.toBe(reporterFailure);
  });

  it("materializes its final snapshot and severs terminal subscriptions", () => {
    let value = 1;
    const publisher = new SnapshotPublisher(
      () => value,
      () => undefined,
    );
    const listener = vi.fn<() => void>();
    const subscription = publisher.view.subscribe(listener);

    value = 2;
    publisher.invalidate();
    publisher[Symbol.dispose]();
    publisher[Symbol.dispose]();

    expect(publisher.view.get()).toBe(2);
    expect(() => publisher.invalidate()).toThrow("Snapshot publisher is disposed");
    expect(() => publisher.view.subscribe(() => undefined)).toThrow(
      "Snapshot publisher is disposed",
    );
    expect(() => subscription[Symbol.dispose]()).not.toThrow();
  });

  it.each([new Error("final reader failed"), undefined])(
    "keeps a failed final read explicit instead of returning the previous snapshot (%s)",
    (failure) => {
      let fail = false;
      const publisher = new SnapshotPublisher(
        () => {
          if (fail) throw failure;
          return 1;
        },
        () => undefined,
      );
      fail = true;
      publisher.invalidate();
      expect(captureError(() => publisher[Symbol.dispose]())).toBe(failure);
      expect(captureError(() => publisher.view.get())).toBeInstanceOf(RecordedFailure);
      expect(() => publisher[Symbol.dispose]()).not.toThrow();
      expect(() => publisher.view.subscribe(() => undefined)).toThrow(
        "Snapshot publisher is disposed",
      );
    },
  );

  it("releases the failed reader and previous snapshot from a retained terminal view", async () => {
    const fixture = createFailedTerminalPublisherFixture();
    await expectCollected({ reader: fixture.reference });
    expect(() => fixture.view.get()).toThrow(RecordedFailure);
  });

  it("validates callback boundaries", () => {
    expect(() => new SnapshotPublisher(undefined as never, () => undefined)).toThrow(
      "Snapshot reader must be a function",
    );
    expect(() => new SnapshotPublisher(() => 0, undefined as never)).toThrow(
      "Snapshot error reporter must be a function",
    );
    const publisher = new SnapshotPublisher(
      () => 0,
      () => undefined,
    );
    expect(() => publisher.view.subscribe(undefined as never)).toThrow(
      "Subscriber must be a function",
    );
  });

  it("does not retain callbacks through a terminal view or subscription", async () => {
    const fixture = createTerminalPublisherFixture();
    await expectCollected(fixture.references);
    expect(fixture.view.get()).toBe(1);
    expect(() => fixture.subscription[Symbol.dispose]()).not.toThrow();
  });

  it("releases a withdrawn listener while other subscriptions remain live", async () => {
    using publisher = new SnapshotPublisher(
      () => 1,
      () => undefined,
    );
    const other = vi.fn<() => void>();
    using _active = publisher.view.subscribe(other);
    function withdraw() {
      const listener = () => undefined;
      const subscription = publisher.view.subscribe(listener);
      subscription[Symbol.dispose]();
      return { subscription, listener: new WeakRef(listener) };
    }
    const { subscription, listener } = withdraw();
    await expectCollected({ listener });
    subscription[Symbol.dispose]();
    publisher.invalidate();
    expect(other).toHaveBeenCalledOnce();
  });
});

function createFailedTerminalPublisherFixture() {
  const owner = {};
  const failure = new Error("final reader failed", { cause: owner });
  let fail = false;
  const publisher = new SnapshotPublisher(
    () => {
      if (fail) throw failure;
      return { owner };
    },
    () => void owner,
  );
  fail = true;
  publisher.invalidate();
  try {
    publisher[Symbol.dispose]();
  } catch (error) {
    if (error !== failure) throw error;
  }
  return { view: publisher.view, reference: new WeakRef(owner) };
}

function createTerminalPublisherFixture() {
  const reader = {};
  const reporter = {};
  const listener = {};
  const publisher = new SnapshotPublisher(
    () => {
      void reader;
      return 1;
    },
    () => void reporter,
  );
  const subscription = publisher.view.subscribe(() => void listener);
  const references = {
    reader: new WeakRef(reader),
    reporter: new WeakRef(reporter),
    listener: new WeakRef(listener),
  };
  publisher[Symbol.dispose]();
  return { view: publisher.view, subscription, references };
}

function captureError(operation: () => void) {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

it("rejects an asynchronous notification batch without losing its rejection", () => {
  expect(() =>
    batchSnapshotNotifications((async () => {
      throw new Error("late failure");
    }) as never),
  ).toThrow("batches must be synchronous");
});

it("reads lazily once per batch and passes the last successful snapshot to the reader", () => {
  const reads: Array<number | undefined> = [];
  using publisher = new SnapshotPublisher<number>(
    (previous) => {
      reads.push(previous);
      return (previous ?? 0) + 1;
    },
    () => {},
  );
  const notifications = vi.fn<() => void>();
  using _subscription = publisher.view.subscribe(notifications);
  batchSnapshotNotifications(() => {
    publisher.invalidate();
    publisher.invalidate();
    expect(reads).toEqual([undefined]);
    expect(notifications).not.toHaveBeenCalled();
  });
  expect(notifications).toHaveBeenCalledOnce();
  expect(publisher.view.get()).toBe(2);
  expect(publisher.view.get()).toBe(2);
  expect(reads).toEqual([undefined, 1]);
});

it("does not expose a mutable subscription binding to snapshot observers or their reporter", () => {
  const receivers: unknown[] = [];
  const failure = new Error("observer failure");
  const publisher = new SnapshotPublisher(
    () => 1,
    function (this: unknown, error) {
      expect(error).toBe(failure);
      receivers.push(this);
    },
  );
  using _subscription = publisher.view.subscribe(function (this: unknown) {
    receivers.push(this);
    throw failure;
  });
  publisher.invalidate();
  expect(receivers).toEqual([undefined, undefined]);
});
