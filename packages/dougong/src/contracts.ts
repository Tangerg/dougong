declare const valueType: unique symbol;

// A Contract is its kind and id. Two modules that create the same one agree without sharing an object.
interface Contract<Kind extends string> {
  readonly kind: Kind;
  readonly id: string;
}

// The value type exists only for the compiler. In a function it is invariant, so a Contract for a
// narrower or wider value cannot stand in for this one.
interface Token<Kind extends string, T> extends Contract<Kind> {
  readonly [valueType]: (value: T) => T;
}

export interface Service<T> extends Token<'service', T> {}
export interface OptionalService<T> extends Token<'optional', T> {}
export interface ExtensionPoint<T> extends Token<'extensionPoint', T> {}
export interface Event<T> extends Token<'event', T> {}

export type Requirement = Contract<'service'> | Contract<'optional'> | Contract<'extensionPoint'>;
export type Provision = Contract<'service'>;
export type ContractValue<C> = C extends Token<string, infer Value> ? Value : never;

export function service<T>(id: string): Service<T> {
  return token('service', id);
}

// The provider may be missing. The consumer then receives undefined and restarts when one appears.
export function optional<T>(service: Service<T>): OptionalService<T> {
  return token('optional', service.id);
}

export function extensionPoint<T>(id: string): ExtensionPoint<T> {
  return token('extensionPoint', id);
}

export function event<T>(id: string): Event<T> {
  return token('event', id);
}

function token<Kind extends string, T>(kind: Kind, id: string) {
  return Object.freeze({ kind, id } satisfies Contract<Kind>) as Token<Kind, T>;
}
