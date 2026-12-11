import type { Logger } from '../logger'

/**
 * A write the flow can survive. Failures are logged with context instead of
 * being swallowed, so a broken permission or rename is visible in the log
 * without aborting a whole setup or refresh pass.
 */
export async function bestEffort(promise: Promise<unknown>, log: Logger, context: string): Promise<void> {
  try {
    await promise
  } catch (error) {
    log.warn(`${context}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
