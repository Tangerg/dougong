// Each node is entered and left once. A back edge reports only the cycle on the current path.
export function walkDependencies<T>(
  roots: Iterable<T>,
  dependencies: (value: T) => Iterable<T>,
  events: {
    readonly enter?: (value: T, parent: T | undefined) => void;
    readonly leave?: (value: T) => void;
    readonly cycle?: (path: ReadonlyArray<T>) => void;
  },
): void {
  const positions = new Map<T, number | null>();
  const stack: Array<{ value: T; edges: Iterator<T> }> = [];
  const enter = (value: T, parent?: T) => {
    const position = positions.get(value);
    if (position === null) return;
    if (position !== undefined) {
      events.cycle?.([...stack.slice(position).map((frame) => frame.value), value]);
      return;
    }
    events.enter?.(value, parent);
    positions.set(value, stack.length);
    stack.push({ value, edges: dependencies(value)[Symbol.iterator]() });
  };
  try {
    for (const root of roots) {
      enter(root);
      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        const edge = frame.edges.next();
        if (!edge.done) enter(edge.value, frame.value);
        else {
          stack.pop();
          positions.set(frame.value, null);
          events.leave?.(frame.value);
        }
      }
    }
  } catch (error) {
    // Match for-of unwinding: close open iterators and preserve the original failure.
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
