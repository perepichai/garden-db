/** The gate answered 429: too many requests from this address. */
export class RateLimitedError extends Error {
  constructor() {
    super('rate-limited');
  }
}

/** Any network, timeout or server problem. The UI shows one friendly message for it. */
export class DbUnavailableError extends Error {
  constructor() {
    super('db-unavailable');
  }
}
