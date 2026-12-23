import type { StandardSchemaV1 } from '@standard-schema/spec';

// An error together with the Installation whose code raised it.
export interface Failure {
  readonly installation: string;
  readonly error: unknown;
}

export interface ErrorDetails {
  // The Installations the error is about. A dependency cycle lists its path.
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
    { cause, details = {} }: ErrorOptions & { readonly details?: ErrorDetails } = {},
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.details = details;
  }
}
