export type Awaitable<T> = T | PromiseLike<T>;

export type Resource = Disposable | AsyncDisposable;
