import { assertSynchronous, type SynchronousResult } from './async-result.js';

const synchronousVisitors = 'Dependency visitors must be synchronous';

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
  // Null marks a node that has been left.
  const positions = new Map<T, number | null>();
  const path: { readonly value: T; readonly edges: readonly T[]; next: number }[] = [];
  const enter = (value: T, parent?: T) => {
    const position = positions.get(value);
    if (position === null) return;
    if (position !== undefined) {
      const cycle = [...path.slice(position).map((step) => step.value), value];
      assertSynchronous(events.cycle?.(cycle), synchronousVisitors);
      return;
    }
    assertSynchronous(events.enter?.(value, parent), synchronousVisitors);
    positions.set(value, path.length);
    path.push({ value, edges: [...dependencies(value)], next: 0 });
  };
  for (const root of roots) {
    enter(root);
    while (path.length) {
      const step = path[path.length - 1]!;
      if (step.next < step.edges.length) enter(step.edges[step.next++]!, step.value);
      else {
        path.pop();
        positions.set(step.value, null);
        assertSynchronous(events.leave?.(step.value), synchronousVisitors);
      }
    }
  }
}
