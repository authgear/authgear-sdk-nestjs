/** Authgear's discovery document or JWKS could not be fetched. */
export class AuthgearUnavailableError extends Error {
  readonly cause?: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'AuthgearUnavailableError';
    this.cause = options?.cause;
  }
}
