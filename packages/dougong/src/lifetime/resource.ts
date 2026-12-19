export type Awaitable<T> = T | PromiseLike<T>;

export type Resource = Disposable | AsyncDisposable;

export interface Publication extends Disposable {
  readonly handle: object;
  publish(): void;
}
