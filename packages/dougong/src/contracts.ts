declare const valueType: unique symbol;

type Invariant<T> = (value: T) => T;

interface Contract<Kind extends string> {
  readonly kind: Kind;
  readonly id: string;
}

interface Token<Kind extends string, T> extends Contract<Kind> {
  readonly [valueType]: Invariant<T>;
}

export interface Service<T> extends Token<'service', T> {}
export interface OptionalService<T> extends Token<'optional', T> {}
export interface ExtensionPoint<T> extends Token<'extensionPoint', T> {}
export interface Event<T> extends Token<'event', T> {}

export type Requirement = Contract<'service'> | Contract<'optional'> | Contract<'extensionPoint'>;
export type Provision = Contract<'service'>;
export type ContractValue<C> = C extends Token<string, infer Value> ? Value : never;

/** Names a capability with one provider at a time. Equal ids name the same Service everywhere. */
export function service<T>(id: string): Service<T> {
  return token('service', id);
}

/** Is `undefined` while nothing provides the Service. The consumer restarts when that changes. */
export function optional<T>(service: Service<T>): OptionalService<T> {
  return token('optional', service.id);
}

/** Names a place where any number of Plugins contribute. Equal ids name the same one everywhere. */
export function extensionPoint<T>(id: string): ExtensionPoint<T> {
  return token('extensionPoint', id);
}

/** Names a notification to whoever is listening. Equal ids name the same Event everywhere. */
export function event<T>(id: string): Event<T> {
  return token('event', id);
}

function token<Kind extends string, T>(kind: Kind, id: string) {
  return Object.freeze({ kind, id } satisfies Contract<Kind>) as Token<Kind, T>;
}
