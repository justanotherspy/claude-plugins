/**
 * What the mod keeps for the session. The contract in `../types` says what each
 * value means. The engine lists the values a module uses by reading its source,
 * and an atom may not leave its file, so every value is read and edited here.
 */

import { atom, read, update, type EngineInterface } from 'claude-code'

import type { Leftovers, MegacookPage, Order, Plate } from '../types'

export type Engine = EngineInterface

const WALL: MegacookPage = { at: 'wall' }

// A `shape` tag changes with the fields of its value: it turns away what an
// earlier version of the mod left behind in a session that is still open.
const order = atom({ plugin: 'megacook', key: 'order' } as const, null, { shape: 'order-1' })
const plates = atom({ plugin: 'megacook', key: 'plates' } as const, {}, { shape: 'plates-1' })
const agreed = atom({ plugin: 'megacook', key: 'agreed' } as const, null)
const page = atom({ plugin: 'megacook', key: 'page' } as const, WALL, { shape: 'page-1' })
const leftovers = atom({ plugin: 'megacook', key: 'leftovers' } as const, [], { shape: 'leftovers-1' })
const busy = atom({ plugin: 'megacook', key: 'busy' } as const, null)
const notice = atom({ plugin: 'megacook', key: 'notice' } as const, null, { shape: 'notice-1' })
const isOpen = atom({ plugin: 'megacook', key: 'isOpen' } as const, false)
const now = atom({ plugin: 'megacook', key: 'now' } as const, 0)

export async function readOrder($: Engine): Promise<Order | null> {
  return read($, order)
}

/** The order stays with the conversation, so a resumed session finds its cooks' copies again. */
export async function editOrder($: Engine, edit: (now: Order | null) => Order | null): Promise<Order | null> {
  return update($, order, edit, { lasts: 'transcript' })
}

/**
 * The order as it is this very moment. A hook that reads a value a second time gets its first answer again, whatever
 * was written since, until it writes that value itself. So whoever has waited for something in a hook asks this way.
 */
export async function orderNow($: Engine): Promise<Order | null> {
  return editOrder($, now => now)
}

export async function readPlates($: Engine): Promise<Record<string, Plate>> {
  return read($, plates)
}

export async function editPlates($: Engine, edit: (now: Record<string, Plate>) => Record<string, Plate>): Promise<void> {
  await update($, plates, edit, { lasts: 'transcript' })
}

export async function readAgreed($: Engine): Promise<string | null> {
  return read($, agreed)
}

export async function editAgreed($: Engine, edit: (now: string | null) => string | null): Promise<void> {
  await update($, agreed, edit)
}

export async function readPage($: Engine): Promise<MegacookPage> {
  return read($, page)
}

export async function editPage($: Engine, edit: (now: MegacookPage) => MegacookPage): Promise<void> {
  await update($, page, edit)
}

export async function readLeftovers($: Engine): Promise<Leftovers[]> {
  return read($, leftovers)
}

export async function editLeftovers($: Engine, edit: (now: Leftovers[]) => Leftovers[]): Promise<void> {
  await update($, leftovers, edit)
}

export async function readBusy($: Engine): Promise<string | null> {
  return read($, busy)
}

export async function editBusy($: Engine, edit: (now: string | null) => string | null): Promise<void> {
  await update($, busy, edit)
}

export async function readNotice($: Engine): Promise<{ text: string; isBad: boolean } | null> {
  return read($, notice)
}

export async function editNotice($: Engine, edit: (now: { text: string; isBad: boolean } | null) => { text: string; isBad: boolean } | null): Promise<void> {
  await update($, notice, edit)
}

export async function readIsOpen($: Engine): Promise<boolean> {
  return read($, isOpen)
}

export async function editIsOpen($: Engine, edit: (now: boolean) => boolean): Promise<void> {
  await update($, isOpen, edit)
}

export async function readNow($: Engine): Promise<number> {
  return read($, now)
}

export async function editNow($: Engine, edit: (now: number) => number): Promise<void> {
  await update($, now, edit)
}
