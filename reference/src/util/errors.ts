/**
 * An error whose message is written for the person using the command.
 * Unexpected failures (Discord API, SQLite, network) are logged and replaced
 * with a generic reply that carries a reference id, so internals are not
 * exposed in Discord.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserError'
  }
}

export function isUserError(error: unknown): error is UserError {
  return error instanceof UserError
}

/** A setup reconciliation problem the operator can act on. */
export class SetupError extends UserError {
  constructor(message: string) {
    super(message)
    this.name = 'SetupError'
  }
}
