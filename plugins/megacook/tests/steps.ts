/** What a person, Claude and the cooks do in the tests, on the pretend computer of `world.ts`. */

import type { CommandRunInput, On } from 'claude-code'
import { expect, type Engine } from 'claude-code/testing'

import { PANE, PNG, ROOT, type World } from './world.ts'

export const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
export const COOK = 'megacook:cook'
export const PLATE = 'mcp__megacook__plate'

export const begin = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
export const type = ($: Engine, args = '') => $.command.run({ command: 'megacook', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as unknown as CommandRunInput)

export type Drawn = {
  find: (query: { key?: string; text?: string | RegExp; type?: string }) => Promise<{ key: string | undefined; text: string; props: Record<string, unknown> } | undefined>
  findAll: (query: { key?: string; text?: string | RegExp; type?: string }) => Promise<{ key: string | undefined; text: string; props: Record<string, unknown> }[]>
}

export const shown = async (ui: Drawn): Promise<string> => (await ui.find({}))?.text ?? ''

type Filled = Drawn & { input: (at: { key: string; text: string; kind?: 'change' | 'submit' }) => Promise<unknown> }

/** Types in a field, by its label. Its key changes with the order, and with every Enter. */
export async function fill(ui: Filled, label: string, text: string, kind: 'change' | 'submit' = 'submit'): Promise<void> {
  const one = (await ui.findAll({ type: 'Input' })).find(({ props }) => props.label === label)
  if (one?.key === undefined) throw new Error(`There is no field called ${label}`)
  await ui.input({ key: one.key, text, kind })
}

export const TAKES = {
  title: 'A racing page',
  kind: 'takes',
  cooks: [
    { dish: 'calm', brief: 'Make index.html calm.', counts: '3 cars' },
    { dish: 'loud', brief: 'Make index.html loud.' },
    { dish: 'paper', brief: 'Make index.html look like paper.' },
  ],
  look: 'fast',
  first_bite: 'one car on a road',
  show: 'shoot',
  taste: 'check',
}

export const STATIONS = {
  title: 'A racing game',
  kind: 'stations',
  cooks: [
    { dish: 'the car', brief: 'Make the car drive.', files: ['src/car.js'] },
    { dish: 'the road', brief: 'Make the road.', files: ['src/road'] },
  ],
}

/** So many cooks, each with a folder of its own. */
export const parts = (many: number, more: Record<string, unknown> = {}) => ({
  title: 'A game',
  kind: 'stations',
  cooks: Array.from({ length: many }, (_, index) => ({ dish: `part ${index}`, brief: `Make part ${index}.`, files: [`src/${index}`] })),
  ...more,
})

export async function hang($: Engine, ticket: Record<string, unknown> = TAKES): Promise<string> {
  const { result } = (await $.tool.call({ tool: 'mcp__megacook__ticket', ...ticket })) as { result?: unknown }
  return String(result)
}

/** What a typed command answers, once what it set off is over. */
export async function say($: Engine, it: World, words = ''): Promise<string> {
  const { text } = (await type($, words)) as { text?: string }
  await it.pass(3)
  return text ?? ''
}

/** What a real cook's turn does, as the engine raises it: the work, the plate, and the last word. */
export async function cook($: Engine, it: World, name: string, files: Record<string, string>, { usd = 0.5, says = `${name} is done.`, reason = 'answer' }: { usd?: number; says?: string; reason?: string } = {}): Promise<void> {
  const { agentId, cwd } = it.spawned.findLast(({ prompt }) => prompt.startsWith(`You are ${name}.`))!
  for (const [path, text] of Object.entries(files)) it.files.set(`${cwd}/${path}`, text)
  Object.assign(it.agent(agentId), { cost: { usd }, taskStatus: 'completed' })
  await $.turn.complete({ turnId: 't', agentId, answer: says, reason } as never)
  await it.pass(3)
}

export const agentOf = (it: World, name: string): string => it.spawned.findLast(({ prompt }) => prompt.startsWith(`You are ${name}.`))!.agentId

/** One request of a cook's model: whether it went out, and what the cook was told if not. */
export async function step($: Engine, agentId: string): Promise<{ answer: string }> {
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude', messageCount: 1, agentId })
  let next = await stream.next()
  while (!next.done) next = await stream.next()
  return next.value as { answer: string }
}

/** The requests that really go out, by the agent that makes them. */
export function requests(on: On): string[] {
  const out: string[] = []
  on('turn.step', async function* (_, e) {
    out.push(e.agentId ?? 'main')
    yield { kind: 'text', index: 0, text: 'on it' } as never
    return { turnId: e.turnId, index: e.index, answer: 'on it', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  return out
}

/** Something that takes until it is let go. */
export function gate(): { open: () => void; wait: Promise<void> } {
  let open!: () => void
  const wait = new Promise<void>(resolve => (open = resolve))
  return { open, wait }
}

type Memory = {
  get: (key: string) => unknown
  put: (key: string, value: unknown) => void
  /** Holds back the answer to the next look at the order, which then is what stood there before. */
  slow: Promise<void> | undefined
}

/** The kept values as the engine holds them, so a test can put back what stood there, as a rewind does. */
export function memory(on: On): Memory {
  const all = new Map<string, { value: unknown; version: number }>()
  const now = (key: string) => all.get(key) ?? { value: undefined, version: 0 }
  on('state.get', { plugin: 'megacook' }, async (_, e) => {
    const value = now(e.key)
    const { slow } = kept
    if (slow && e.key === 'order') {
      kept.slow = undefined
      await slow
    }
    return { value } as never
  })
  on('state.set', { plugin: 'megacook' }, (_, e) => {
    const { version } = now(e.key)
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } } as never
    all.set(e.key, { value: e.value, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } } as never
  })
  const kept: Memory = { get: key => now(key).value, put: (key, value) => void all.set(key, { value, version: now(key).version + 1 }), slow: undefined }
  return kept
}

/** The show and taste commands of the ticket: a picture, and a test that passes. */
export function kitchen(it: World): void {
  it.commands.shoot = ({ env }) => void it.files.set(env.PLATE!, PNG)
  it.commands.check = () => ({})
}

/** Hangs a ticket, says go, and gives the wall. */
export async function cooking($: Engine, it: World, ticket: Record<string, unknown> = TAKES) {
  await begin($)
  expect(await hang($, ticket)).toContain('The ticket is up')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'go' })
  await it.pass(3)
  return ui
}
