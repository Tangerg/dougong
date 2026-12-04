import { assertSynchronous, type SynchronousResult } from "./async-result.js";

const synchronousVisitors = "Dependency visitors must be synchronous";

// Each node is entered and left once. A back edge reports only the cycle on the current path.
export function walkDependencies<T>(
  roots: Iterable<T>,
  dependencies: (value: T) => Iterable<T>,
  events: {
    readonly enter?: (value: T, parent: T | undefined) => SynchronousResult<void>;
    readonly leave?: (value: T) => SynchronousResult<void>;
    readonly cycle?: (path: ReadonlyArray<T>) => SynchronousResult<void>;
  },
): void {
  const positions = new Map<T, number | null>();
  const stack: Array<{ value: T; edges: Iterator<T> }> = [];
  const enter = (value: T, parent?: T) => {
    const position = positions.get(value);
    if (position === null) return;
    if (position !== undefined) {
      assertSynchronous(
        events.cycle?.([...stack.slice(position).map((frame) => frame.value), value]),
        synchronousVisitors,
      );
      return;
    }
    assertSynchronous(events.enter?.(value, parent), synchronousVisitors);
    positions.set(value, stack.length);
    stack.push({ value, edges: dependencies(value)[Symbol.iterator]() });
  };
  for (const root of roots) {
    try {
      enter(root);
      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        const edge = frame.edges.next();
        if (!edge.done) enter(edge.value, frame.value);
        else {
          stack.pop();
          positions.set(frame.value, null);
          assertSynchronous(events.leave?.(frame.value), synchronousVisitors);
        }
      }
    } catch (error) {
      // Close dependencies before for-of closes their root iterator. Preserve the visitor's failure.
      for (const { edges } of stack.reverse()) {
        try {
          edges.return?.();
        } catch {
          // An iterator may itself throw while closing.
        }
      }
      throw error;
    }
  }
}
