/** The result of a callback, or a Promise of it if it can be awaited. */
export type CallbackResult<Result> =
  Result extends PromiseLike<unknown> ? Promise<Awaited<Result>> : Result;

export function adopt<Result>(result: Result): CallbackResult<Result> {
  const then = (result as Partial<PromiseLike<unknown>> | null | undefined)?.then;
  return (typeof then === 'function' ? Promise.resolve(result) : result) as CallbackResult<Result>;
}

export function runToEnd<Result>(callback: () => Result, end: () => void): CallbackResult<Result> {
  let result: CallbackResult<Result>;
  try {
    result = adopt(callback());
  } catch (error) {
    end();
    throw error;
  }
  if (result instanceof Promise) return result.finally(end) as CallbackResult<Result>;
  end();
  return result;
}
