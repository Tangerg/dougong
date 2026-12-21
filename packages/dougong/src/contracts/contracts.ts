import { assertTrimmedText, isTrimmedText } from '../primitives/text.js';

declare const contractBrand: unique symbol;
declare const contractValueSlot: unique symbol;

// Both variance positions prevent a token for a narrower value from satisfying a wider Contract.
interface ContractValueSlot<T> {
  readonly value: T;
  readonly accept: (value: T) => void;
}

const contractKinds = {
  service: { name: 'Service', article: 'a' },
  extensionPoint: { name: 'ExtensionPoint', article: 'an' },
  event: { name: 'Event', article: 'an' },
} as const;

export type ContractKind = keyof typeof contractKinds;

type TokenKind = ContractKind | 'optional';

export interface TokenAddress<Kind extends TokenKind> {
  readonly kind: Kind;
  readonly id: string;
}

interface Identity<Kind extends TokenKind> extends TokenAddress<Kind> {
  readonly [contractBrand]: Kind;
}

interface Token<T, Kind extends TokenKind> extends Identity<Kind> {
  readonly [contractValueSlot]: ContractValueSlot<T>;
}

export interface Service<T> extends Token<T, 'service'> {}
export interface OptionalService<T> extends Token<T, 'optional'> {}
export interface ExtensionPoint<T> extends Token<T, 'extensionPoint'> {}
export interface Event<T> extends Token<T, 'event'> {}

// Optionality belongs to a requirement. It never creates a separate provider namespace.
export type ServiceIdentity = Identity<'service'>;
export type Requirement = ServiceIdentity | Identity<'optional'> | Identity<'extensionPoint'>;
export type ContractValue<T> = T extends Token<infer Value, ContractKind> ? Value : never;

export function contractKindName(kind: ContractKind): string {
  return contractKinds[kind].name;
}

function expectedContract(kind: ContractKind) {
  const { article, name } = contractKinds[kind];
  return `Expected ${article} ${name}`;
}

function token<T, Kind extends TokenKind>(kind: Kind, id: string): Token<T, Kind> {
  assertTrimmedText(id, 'Contract id');
  return Object.freeze({ kind, id } satisfies TokenAddress<Kind>) as Token<T, Kind>;
}

export function service<T>(id: string): Service<T> {
  return token('service', id);
}

export function event<T>(id: string): Event<T> {
  return token('event', id);
}

export function extensionPoint<T>(id: string): ExtensionPoint<T> {
  return token('extensionPoint', id);
}

export function optional<T>(service: Service<T>): OptionalService<T> {
  return Object.freeze({
    kind: 'optional',
    id: contractId(service, 'service', 'optional() expects a Service'),
  } satisfies TokenAddress<'optional'>) as OptionalService<T>;
}

// Read foreign tokens once. Only a declaration that retains the address needs a frozen copy.
export function contractId(value: unknown, expected: ContractKind, message?: string): string {
  const input = value as Partial<TokenAddress<ContractKind>> | null;
  const id = input && typeof input === 'object' && input.kind === expected ? input.id : undefined;
  if (!isTrimmedText(id)) throw new TypeError(message ?? expectedContract(expected));
  return id;
}

export function readRequirement(
  value: unknown,
  message = 'Expected a Service or ExtensionPoint',
): TokenAddress<Requirement['kind']> {
  if (!value || typeof value !== 'object') throw new TypeError(message);
  const input = value as Partial<TokenAddress<TokenKind>>;
  const kind = input.kind;
  if (kind !== 'service' && kind !== 'optional' && kind !== 'extensionPoint')
    throw new TypeError(message);
  const id = input.id;
  if (!isTrimmedText(id)) throw new TypeError(message);
  return { kind, id };
}
