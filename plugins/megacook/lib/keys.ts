/** Which button of the panel gets the keyboard. */

export type Aim = {
  page: string
  /** What the keyboard can reach here, in the order it is drawn. */
  keys: string[]
  /** What the page is about. It gets the keyboard when the page opens. */
  first: string
  /** Where the keyboard goes from a button that is gone, by that button. Else to `safe`. */
  after?: Record<string, string>
  /** A button that does no harm when it is pressed by mistake. */
  safe: string
}

/**
 * Keeps the keyboard on the button the person had it on while others come and
 * go, and answers nothing when it need not move. A terminal remembers the place
 * and not the button, so an Enter meant for one would press its neighbour.
 */
export function whereTo(before: Aim | undefined, now: Aim, held: string): string | undefined {
  const { page, keys, first, after = {}, safe } = now
  if (page !== before?.page) return first
  if (keys.join(' ') === before.keys.join(' ')) return undefined
  if (keys.includes(held)) return held
  const next = after[held]
  return next !== undefined && keys.includes(next) ? next : safe
}

/** Where the keyboard was last, for as long as the panel stays open. */
export const ring: { aimed?: Aim | undefined; held: string } = { held: '' }
