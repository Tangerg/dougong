import { assertSynchronous, type SynchronousResult } from "./async-result.js";
import { Iteration, synchronousValues } from "./synchronous-iteration.js";

const synchronousIterators = "Dependencies must be synchronous iterables";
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
  const stack: Iteration<T, T>[] = [];
  const enter = (value: T, parent?: T) => {
    const position = positions.get(value);
    if (position === null) return;
    if (position !== undefined) {
      assertSynchronous(
        events.cycle?.([...stack.slice(position).map((frame) => frame.parent), value]),
        synchronousVisitors,
      );
      return;
    }
    assertSynchronous(events.enter?.(value, parent), synchronousVisitors);
    positions.set(value, stack.length);
    stack.push(new Iteration(dependencies(value), value, synchronousIterators));
  };
  for (const root of synchronousValues(roots, synchronousIterators)) {
    try {
      enter(root);
      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        const edge = frame.next();
        if (!edge.done) enter(edge.value, frame.parent);
        else {
          stack.pop();
          positions.set(frame.parent, null);
          assertSynchronous(events.leave?.(frame.parent), synchronousVisitors);
        }
      }
    } catch (error) {
      // Close dependencies before for-of closes their root iterator. Preserve the visitor's failure.
      for (const frame of stack.reverse()) {
        try {
          frame.return();
        } catch {
          // An iterator may itself throw while closing.
        }
      }
      throw error;
    }
  }
}
