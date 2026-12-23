import type { StandardSchemaV1 } from '@standard-schema/spec';

export interface Failure {
  readonly installation: string;
  readonly error: unknown;
}

export interface ErrorDetails {
  readonly installations?: readonly string[];
  readonly contract?: string;
  readonly failures?: readonly Failure[];
  readonly issues?: readonly StandardSchemaV1.Issue[];
}

export class DougongError extends Error {
  override readonly name = 'DougongError';
  readonly code: string;
  readonly details: ErrorDetails;

  constructor(
    code: string,
    message: string,
    options: ErrorOptions & { readonly details?: ErrorDetails } = {},
  ) {
    super(message, options);
    this.code = code;
    this.details = options.details ?? {};
  }
}

export function combineErrors(errors: readonly unknown[], message: string): unknown {
  return errors.length === 1 ? errors[0] : new AggregateError(errors, message);
}
