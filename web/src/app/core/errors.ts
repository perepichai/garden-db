/** Any network, timeout or server problem. The UI shows one friendly message for it. */
export class DbUnavailableError extends Error {
  constructor() {
    super('db-unavailable');
  }
}
