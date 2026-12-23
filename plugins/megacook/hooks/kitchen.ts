/**
 * Runs the order: cuts a copy of the project for each cook, starts and stops
 * them, plates what they make, watches the heat, and lands what is kept.
 *
 * Four lines keep things from running into each other, and are always taken in
 * this order: what lands in the project, one for each copy, one for the ticket's
 * show and taste commands, which may want the same screen, and one for git.
 */

import { ring } from '../lib/keys.ts'
import { MOST_BYTES, readPicture } from '../lib/plate.ts'
import {
  addMess, catchUp, changes, Clash, copyPlace, findRepo, gitTrouble, ignoredIn, land, leftovers, makeCopy, makeRepo, messAfter, pin, placeOf, saveTrouble, snap, snapAt, sweep, treeOf, unsettled, without,
  type Ran, type Run,
} from '../lib/git.ts'
import { climbs, isInside, namesProject, resolve, sharedGit, usesGitHub } from '../lib/guard.ts'
import {
  briefFor, clip, commandsFor, commandsOf, count, covers, describe, headline, HIGHEST_CAP, isGoing, isHeatOff, isIn, isOut, LAST_CALL, mergeNote, money, MOST_NAMED, MOST_WORDS, names, needsUs, newOrder, plain, readCap,
  readTicket, shortPath, some, spent, tail,
} from '../lib/ticket.ts'
import type { Cook, MegacookPage, Mess, Order, Plate, Repo, Snap } from '../types'
import {
  editAgreed, editBusy, editIsOpen, editLeftovers, editNotice, editNow, editOrder, editPage, editPlates, orderNow, readAgreed, readIsOpen, readOrder, readPlates, type Engine,
} from './state.ts'

export const PANE = 'megacook'
export const COOK = 'megacook:cook'

const POLL_MS = 2000
const SHOW_MS = 120_000
const TASTE_MS = 600_000
const PREP_MS = 600_000
const FIRST_PORT = 4300
/** Polls in a row that may miss a cook before it counts as gone. */
const MOST_MISSED = 3
/** How long an agent's first step waits for the order to learn whose agent it is. */
const HIRE_MS = 5000
/** What git ignores can be a great many files. The first of them say enough. */
const MOST_IGNORED = 500

export const settings = { cap: 10, atOnce: 3, model: 'inherit' }

/** Which cook of which order. A slow job must not write to the order that came after its own. */
type At = { orderId: string; id: string }
type Seat = { order: Order; cook: Cook }
/** A cook that has a copy of the project. */
type Bench = { order: Order & { repo: Repo }; cook: Cook & { path: string; base: Snap } }

/** What the ticket's commands left in a copy: files git would save, and files it ignores. None of it is the cook's work. */
type Notes = { mess: Mess; ignored: string[] }

// This window's own notes. They start over when the mod reloads.
const notes = new Map<string, Notes>()
/** Files a cook wrote itself while one of the ticket's commands ran in its copy. */
const written = new Map<string, Set<string>>()
const pictures = new Map<string, string>()
/** The newest start of each cook. One that was stopped and sent back while it got ready has two, and only the last may go on. */
const starts = new Map<string, symbol>()
/** Starts that have asked for an agent and not written its id down yet. */
const hiring = new Set<symbol>()
/** Every agent Megacook ever started here, on an order or not. */
const hired = new Set<string>()
/** Agents whose last words are Megacook's and not their own. */
const braked = new Set<string>()
const missed = new Map<string, number>()
/** Cooks that settle a conflict with the project because the person wanted to keep their work. */
const settling = new Set<string>()
const doing: string[] = []
const labels = new Map<string, string>()
let isPolling = false
let isLighting = false
let lastCall = ''
/** The ticket the person has had before their eyes. */
let seenId: string | undefined

const inLine = () => {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job, job)
    last = next.catch(() => {})
    return next
  }
}
const inGit = inLine()
const onStove = inLine()
const onPass = inLine()
const benches = new Map<string, ReturnType<typeof inLine>>()
/** One thing at a time in each copy: a save point must not come between a command and the notes on what it left. */
function inCopy<T>(at: At, job: () => Promise<T>): Promise<T> {
  const line = benches.get(keyOf(at)) ?? inLine()
  benches.set(keyOf(at), line)
  return line(job)
}

// ---------------------------------------------------------------- small tools

export const explain = (error: unknown): string => plain(error instanceof Error ? error.message : String(error))

// The engine follows `$` into function declarations alone, so nothing that takes it is an arrow.
function runner($: Engine): Run {
  return (argv, init) => $.process.run(argv, init)
}

/** Starts work after the current event is over, so a press or a command answers at once. */
export function later($: Engine, job: () => Promise<unknown>, ms = 1): void {
  $.clock.after(ms, () => {
    void job().catch(error => tell($, explain(error), true))
  })
}

/** Says something in the panel, and beside it when the panel is shut. */
export async function tell($: Engine, words: string, isBad = false): Promise<void> {
  const text = plain(words)
  await editNotice($, () => ({ text, isBad }))
  if (!(await isPanelOpen($))) $.ui.toast(clip(text.replace(/\s+/g, ' '), 200), { timeoutMs: 8_000 })
}

export async function hush($: Engine): Promise<void> {
  await editNotice($, () => null)
}

/** Runs one piece of work with its name on show, and says what went wrong. */
export function start($: Engine, label: string, job: () => Promise<unknown>): void {
  later($, async () => {
    doing.push(label)
    try {
      await editBusy($, () => label)
      await hush($)
      await job()
    } catch (error) {
      await tell($, explain(error), true)
    } finally {
      doing.splice(doing.indexOf(label), 1)
      await editBusy($, () => doing.at(-1) ?? null)
    }
  })
}

export async function isPanelOpen($: Engine): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
}

/**
 * Opens the panel. It takes the keyboard only when the person asked for it: a
 * ticket comes up while they may be typing, and must not get that Enter.
 */
export async function show($: Engine, page: MegacookPage = { at: 'wall' }, { isAsked = true } = {}): Promise<boolean> {
  await editPage($, () => page)
  if (isAsked) ring.aimed = undefined
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'Megacook', ...(isAsked ? { focus: true } : {}), closeOnEscape: true, rows: 24 })
  await editIsOpen($, () => isPlaced)
  if (isPlaced && page.at === 'wall') await markSeen($)
  return isPlaced
}

/** Notes that the person has read, or can read right now, what the ticket would run. */
export async function markSeen($: Engine): Promise<void> {
  seenId = (await readOrder($))?.id
}

export async function isSeen($: Engine): Promise<boolean> {
  return seenId !== undefined && (await readOrder($))?.id === seenId
}

export async function go($: Engine, page: MegacookPage): Promise<void> {
  await hush($)
  await editPage($, () => page)
}

const keyOf = ({ orderId, id }: At): string => `${orderId}/${id}`
const refOf = ({ orderId, id }: At): string => `refs/megacook/${orderId}/${id}`

async function seat($: Engine, { orderId, id }: At): Promise<Seat | undefined> {
  const order = await readOrder($)
  const cook = order?.id === orderId ? order.cooks.find(one => one.id === id) : undefined
  return order && cook ? { order, cook } : undefined
}

async function need($: Engine, at: At): Promise<Bench> {
  const found = await seat($, at)
  if (!found?.cook.path || !found.cook.base || !found.order.repo) throw new Error(`${found?.cook.name ?? 'This cook'} has no copy to work with yet.`)
  return found as Bench
}

async function editCook($: Engine, { orderId, id }: At, edit: (cook: Cook) => Cook): Promise<void> {
  await editOrder($, order => (order?.id === orderId ? { ...order, cooks: order.cooks.map(cook => (cook.id === id ? edit(cook) : cook)) } : order))
}

async function cookOf($: Engine, agentId: string): Promise<(Seat & { at: At }) | undefined> {
  const order = await readOrder($)
  const cook = order?.cooks.find(one => one.agentId === agentId)
  return order && cook ? { order, cook, at: { orderId: order.id, id: cook.id } } : undefined
}

/** Whether an agent is one of Megacook's, on this order or on none. */
async function isCook($: Engine, agentId: string): Promise<boolean> {
  return hired.has(agentId) || (await $.agent.list()).some(one => one.id === agentId && one.type === COOK)
}

export const isHired = (agentId: string): boolean => hired.has(agentId)

/** The cook an agent works for. An agent takes its first step before its id is written down here, so that is waited for. */
async function workerOf($: Engine, agentId: string): Promise<(Seat & { at: At }) | undefined> {
  let found = await cookOf($, agentId)
  if (found || !(await isCook($, agentId))) return found
  for (let waited = 0; ; waited += 100) {
    // Asked before looking, and not after: an id may be written down in between.
    const isLast = hiring.size === 0 || waited >= HIRE_MS
    await orderNow($)
    found = await cookOf($, agentId)
    if (found || isLast) return found
    await $.clock.sleep(100)
  }
}

/** The folder a cook works in: the same one in its copy that the session has in the project. */
const folderOf = ({ order, cook }: Seat): string => [cook.path, order.repo?.prefix].filter(Boolean).join('/')

/** The other take that is in the project now. This one stays apart from it: they are two answers to one question. */
export function rivalOf(order: Order, { id }: Cook): Cook | undefined {
  return order.kind === 'takes' ? order.cooks.find(one => one.id !== id && isIn(one)) : undefined
}

/** Whether the project has moved on since a cook's copy was cut. */
export function isOld(order: Order, cook: Cook): boolean {
  if (!order.save || !cook.base || cook.status === 'kept' || rivalOf(order, cook)) return false
  return cook.base.tree !== order.save.tree
}

// ------------------------------------------------------------------ the ticket

const isOpen = (order: Order | null): order is Order & { stage: 'cooking' } => order?.stage === 'cooking' && order.cooks.some(cook => cook.status !== 'kept' && cook.status !== 'fired')

/**
 * Starts a turn for something the person did, which `act` names. The engine
 * counts it as theirs only at their own machine. Elsewhere, as in a cloud
 * session, it refuses a prompt from a command that is still being answered, so
 * the same words follow a moment later as a prompt of the plugin's.
 */
async function askClaude($: Engine, act: string, text: string): Promise<void> {
  try {
    await $.prompt.submit({ text, asUser: true, consent: act })
  } catch {
    later($, async () => {
      try {
        await $.prompt.submit({ text, asUser: true })
      } catch (error) {
        await tell($, `Claude did not get your words. ${explain(error)}`, true)
      }
    }, 50)
  }
}

/**
 * Hands the person's own words to Claude, which writes the ticket with them.
 * `act` names what they pressed or typed, so the turn counts as theirs.
 */
export async function takeOrder($: Engine, words: string, act: string): Promise<void> {
  if (isOpen(await readOrder($))) throw new Error('An order is still open. Close it first (/megacook close), or send a cook back to work with what you want.')
  await askClaude($, act, `Cook this with Megacook: ${words.trim()}\n\n(Load the megacook:taking-orders skill, look at the project, and hang a ticket with the mcp__megacook__ticket tool. Do not build any of it yourself. The cooks start when I say so on the ticket.)`)
}

/** Sends the ticket back to Claude with what is wrong with it. */
export async function sendBack($: Engine, words: string, act: string): Promise<void> {
  const order = await readOrder($)
  if (order?.stage !== 'ticket') throw new Error('There is no ticket up.')
  await askClaude($, act, `About the Megacook ticket ${JSON.stringify(order.title)}: ${words.trim()}\n\n(Hang it again with the mcp__megacook__ticket tool, with that changed and the rest as it was.)`)
}

/** Hangs what Claude wrote. Answers with what Claude reads. */
export async function hangTicket($: Engine, input: Record<string, unknown>): Promise<string> {
  const open = await readOrder($)
  if (isOpen(open)) {
    return `An order is still open, so this ticket was not hung:\n${describe(open)}\nTo have a cook change something, the person types it on that cook's page (/megacook) or as "/megacook tell ${open.cooks[0]!.name} <what to change>". For something new, they close the order first, on the wall or with /megacook close.`
  }
  const { ticket, problems } = readTicket(input)
  if (!ticket) return `The ticket was not hung. Fix this and call the tool again:\n${problems.map(problem => `- ${problem}`).join('\n')}`
  const trouble = await gitTrouble(runner($))
  if (trouble) return `The ticket was not hung. ${trouble}`
  const repo = await findRepo(runner($), await $.session.root())
  // A cap the person set on the ticket is for this order, also when the ticket is written again.
  const cap = open?.stage === 'ticket' ? open.cap : settings.cap
  const id = await newId($)
  await editOrder($, () => ({ ...newOrder(ticket, { id, cap }), ...(repo ? { repo } : { isNew: true }) }))
  await editPlates($, () => ({}))
  await editAgreed($, () => null)
  await hush($)
  const isShown = await show($, { at: 'wall' }, { isAsked: false })
  const next = isShown
    ? 'The ticket is up on the wall. Nothing has started: the person reads it, and presses "Let them cook" or types /megacook go. Tell them in one line that it is up, and stop there.'
    : 'The ticket is written, and the person does not see it yet. Nothing has started. Tell them in one line to type /megacook to read it, and stop there.'
  return `${next} Do not make any of it yourself.${ticket.show || ticket.dishes.some(dish => dish.show) ? '' : ' It has no show command, so the wall can show no pictures of the work.'}`
}

async function newId($: Engine): Promise<string> {
  return (await $.clock.now()).toString(36)
}

/** The person said yes to what the ticket says. */
export async function letThemCook($: Engine): Promise<void> {
  if (isLighting) return
  isLighting = true
  try {
    await light($)
  } finally {
    isLighting = false
  }
}

async function light($: Engine): Promise<void> {
  const order = await readOrder($)
  if (!order || order.stage === 'done') throw new Error('There is no ticket up.')
  if (order.stage === 'cooking') return carryOn($, order)
  const run = runner($)
  if (!(await $.agent.limits()).isBackgroundEnabled) throw new Error('Background agents are turned off here, and every cook is one.')
  const trouble = await gitTrouble(run)
  if (trouble) throw new Error(trouble)
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'] as const) {
    if (await gitVariable($, name)) throw new Error(`${name} is set where Claude Code was started, which would send Megacook's git to the wrong place. Start Claude Code from a plain shell.`)
  }
  const cwd = await $.session.root()
  let repo = await findRepo(run, cwd)
  if (!repo) {
    const home = (await $.env.get('HOME')) ?? ''
    if (cwd === '/' || cwd === home) throw new Error('This is your home folder. Open Claude Code in a folder of its own for this, since every cook gets a copy of the whole of it.')
    repo = await makeRepo(run, cwd)
  }
  const tooMuch = await saveTrouble(run, repo)
  if (tooMuch) throw new Error(tooMuch)
  // The conversation may have gone back to this ticket after it was cooked once, and the copies of that time have its id.
  const id = await newId($)
  await editOrder($, now => (now?.id === order.id ? { ...omit(now, 'save'), id, repo } : now))
  seenId = id
  // It stays a ticket until the project is saved. Without that no cook can start, and nothing could be undone.
  await refreshSave($)
  await editOrder($, now => (now?.id === id ? { ...now, stage: 'cooking' } : now))
  await editAgreed($, () => id)
  await go($, { at: 'wall' })
  await fillStoves($)
}

/** An order that came back with a resumed conversation may run its commands again. Its cooks wait to be sent back one by one. */
async function carryOn($: Engine, order: Order): Promise<void> {
  if ((await readAgreed($)) === order.id) throw new Error('This order is open already.')
  await editAgreed($, () => order.id)
  const plates = await readPlates($)
  for (const { id, work, status } of order.cooks) {
    // Whoever worked on before this could not have its picture taken.
    if (work && status === 'plated' && plates[id]?.tree !== work.tree) later($, () => takePlate($, { orderId: order.id, id }))
  }
  await tell($, 'Its commands may run again. The cooks that were stopped stay stopped: open one, and say what it should go on with.')
}

/** The engine lists the variables a mod reads by their names in its source. */
async function gitVariable($: Engine, name: 'GIT_DIR' | 'GIT_WORK_TREE' | 'GIT_INDEX_FILE'): Promise<string | undefined> {
  if (name === 'GIT_DIR') return $.env.get('GIT_DIR')
  return name === 'GIT_WORK_TREE' ? $.env.get('GIT_WORK_TREE') : $.env.get('GIT_INDEX_FILE')
}

export async function setCap($: Engine, cap: number): Promise<void> {
  await editOrder($, order => order && { ...order, cap, cooks: order.cooks.map(cook => (cook.status === 'waiting' ? omit(cook, 'note') : cook)) })
  await fillStoves($)
}

/** The cap after one more helping of heat: as much again, and never more than a new order gets. */
export function nextCap(order: Order): number {
  const now = Math.max(order.cap, spent(order))
  return Math.min(HIGHEST_CAP, Math.ceil(Number(((now + Math.min(now, settings.cap)) * 100).toFixed(4))) / 100)
}

/** Raises the cap, and sends back whoever the old one stopped. */
export async function turnUp($: Engine, cap: number): Promise<void> {
  const order = await readOrder($)
  if (!order) return
  if (order.cooks.some(cook => cook.status === 'cold')) await mustBeAgreed($, order.id)
  await editOrder($, now => now && {
    ...now,
    cap,
    cooks: now.cooks.map(cook => (cook.status === 'cold' ? { ...omit(cook, 'note'), status: 'waiting', toSay: cook.toSay ?? 'The heat is back on. Go on where you were.' } : cook.status === 'waiting' ? omit(cook, 'note') : cook)),
  })
  await fillStoves($)
}

/** A cap in the person's own words, for the order that is up or open. Answers with what they read. */
export async function changeCap($: Engine, words: string): Promise<string> {
  const cap = readCap(words)
  if (cap === undefined) return `The heat cap has to be a number of dollars, up to ${HIGHEST_CAP}.`
  await readBills($)
  const order = await readOrder($)
  if (!order || order.stage === 'done') return 'No order is open. A new one gets its cap on the ticket.'
  if (order.stage === 'ticket' || cap <= spent(order)) await setCap($, cap)
  else await turnUp($, cap)
  return `This order may cost ${money(cap)} now. It has cost ${money(spent(order))}.${cap <= spent(order) ? ' Every cook stops at its next step.' : ''}`
}

function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): T {
  const rest = { ...value }
  for (const key of keys) delete rest[key]
  return rest
}

// ------------------------------------------------------------------ save points

/** Saves the project as it is now, if it changed since the last time. */
export async function refreshSave($: Engine): Promise<Snap> {
  const run = runner($)
  return inGit(async () => {
    const order = await readOrder($)
    if (!order?.repo) throw new Error('There is no order to save the project for.')
    const save = await snap(run, await placeOf(run, order.repo.root, order.id), {
      ref: `refs/megacook/${order.id}/save`,
      message: `megacook: before ${order.title}`,
      ...(order.save ? { parent: order.save } : {}),
    })
    if (save.commit !== order.save?.commit) await editOrder($, now => (now?.id === order.id ? { ...now, save } : now))
    return save
  })
}

/** Saves a copy, and notes what is in it. */
async function saveCopy($: Engine, at: At): Promise<Snap> {
  const run = runner($)
  return inGit(async () => {
    const { order, cook } = await need($, at)
    const { repo } = order
    const place = await copyPlace(run, repo, cook.path, at.orderId)
    const { mess, ignored } = await readNotes($, at, cook.path)
    const { nested, ...work } = await snap(run, place, { ref: refOf(at), message: `megacook: ${cook.name}`, parent: cook.base, mess })
    const changed = await changes(run, repo, cook.base.commit, work.commit)
    // What a cook has not heard of yet it can not have settled.
    const mustFix = cook.knowsConflict ? await unsettled(run, repo, work.commit, cook.mustFix) : cook.mustFix
    const strays = order.kind === 'stations' ? changed.map(({ path }) => path).filter(path => !covers(cook.files, path)) : []
    const loose = [...nested.map(path => `${shortPath(path)} (it has a git of its own)`), ...(await ignoredIn(run, place)).filter(path => !ignored.includes(path)).map(path => shortPath(path))]
    // The whole order is one value with a limit, so a list keeps its first few and its length.
    await editCook($, at, now => ({
      ...omit(now, 'unlanded'),
      work,
      changed: changed.slice(0, MOST_NAMED).map(one => ({ ...one, path: shortPath(one.path) })),
      changedCount: changed.length,
      strays: strays.slice(0, 10).map(path => shortPath(path)),
      mustFix,
      left: Object.keys(mess).length,
      ...(loose.length ? { unlanded: [...loose.slice(0, 10), ...(loose.length > 10 ? [`${loose.length - 10} more`] : [])] } : {}),
    }))
    return work
  })
}

/** What happened when a copy was brought up to date. */
type Caught = { conflicts: string[]; before: { from: string; to: string }; hadWork: boolean }

/** Puts the newest version of the project under a cook's work. Answers with nothing when the copy stood on it already. */
async function bringUp($: Engine, at: At): Promise<Caught | undefined> {
  const save = await refreshSave($)
  const work = await saveCopy($, at)
  const { order: { repo }, cook } = await need($, at)
  if (cook.base.tree === save.tree) return undefined
  const run = runner($)
  return inGit(async () => {
    const { mess, ignored } = await readNotes($, at, cook.path)
    const { merged, conflicts } = await catchUp(run, repo, await copyPlace(run, repo, cook.path, at.orderId), { base: cook.base, work, save, ref: refOf(at) })
    await pin(run, repo.root, `refs/megacook/${at.orderId}/before-${at.id}`, work.commit)
    await writeNotes($, at, cook.path, { mess: await messAfter(run, repo, mess, merged.commit), ignored })
    await editCook($, at, now => ({
      ...omit(now, 'tasted', 'isReady', ...(conflicts.length ? ['knowsConflict' as const] : [])),
      base: save,
      work: merged,
      mustFix: [...new Set([...cook.mustFix, ...conflicts])],
      ...(conflicts.length ? { beforeMerge: work.commit } : {}),
    }))
    return { conflicts, before: { from: cook.base.commit, to: work.commit }, hadWork: cook.changedCount > 0 }
  })
}

// ---------------------------------------------------------------- the commands

/** Our own folder in a copy. A program in there may have put a link in its place, which would lead our files somewhere else. */
async function ourFolder($: Engine, path: string): Promise<string> {
  const folder = `${path}/.megacook`
  const { isLink } = await $.fs.stat(folder).catch(() => ({ isLink: false }))
  if (isLink) throw new Error(`Something in this copy has made ${folder} a link, so Megacook leaves the copy alone.`)
  return folder
}

async function readNotes($: Engine, at: At, path: string): Promise<Notes> {
  const held = notes.get(keyOf(at))
  if (held) return held
  const found = await $.fs.read(`${path}/.megacook/mess.json`).then(text => JSON.parse(text) as Partial<Notes>).catch((): Partial<Notes> => ({}))
  const read = { mess: found.mess ?? {}, ignored: found.ignored ?? [] }
  notes.set(keyOf(at), read)
  return read
}

async function writeNotes($: Engine, at: At, path: string, next: Notes): Promise<void> {
  notes.set(keyOf(at), next)
  await $.fs.write(`${await ourFolder($, path)}/mess.json`, JSON.stringify(next))
}

/** Nothing on a ticket runs before the person has read it in this session. */
async function mustBeAgreed($: Engine, orderId: string): Promise<void> {
  if ((await readAgreed($)) !== orderId) throw new Error('This order came back with the conversation, and nobody has said yes to its commands since. /megacook shows them, and /megacook go lets them run again.')
}

/** Runs one of the ticket's commands in a cook's copy, and notes the files it leaves as nobody's work. */
async function runInCopy($: Engine, at: At, command: string, { timeoutMs, env = {} }: { timeoutMs: number; env?: Record<string, string> }): Promise<Ran> {
  await mustBeAgreed($, at.orderId)
  const run = runner($)
  const { order, cook } = await need($, at)
  const look = async () => {
    // A command may have done anything to the copy, so its place is looked up each time.
    const place = await copyPlace(run, order.repo, cook.path, at.orderId)
    return { tree: await treeOf(run, place), ignored: await ignoredIn(run, place) }
  }
  const before = await inGit(look)
  const own = new Set<string>()
  written.set(keyOf(at), own)
  const { enabled } = ((await $.settings.read({ key: 'sandbox' })) ?? {}) as { enabled?: boolean }
  let ran: Ran
  try {
    ran = await $.process.run(['sh', '-c', command], {
      cwd: folderOf({ order, cook }),
      env: { PROJECT: [order.repo.root, order.repo.prefix].filter(Boolean).join('/'), PORT: String(FIRST_PORT + 10 * order.cooks.indexOf(cook)), ...env },
      timeoutMs,
      // Where the person has their agents' commands in a sandbox, these stay in it as well.
      ...(enabled === true ? { sandbox: true as const } : {}),
    })
  } catch (error) {
    ran = { exitCode: 124, stdout: '', stderr: `${explain(error)}\nIt may take ${timeoutMs / 1000} seconds. If it starts a server, it has to stop it too, and send its output to /dev/null.` }
  }
  written.delete(keyOf(at))
  await inGit(async () => {
    const after = await look()
    const known = await readNotes($, at, cook.path)
    const mess = await addMess(run, order.repo, known.mess, before.tree, after.tree)
    for (const path of own) delete mess[path]
    const made = after.ignored.filter(path => !before.ignored.includes(path) && ![...own].some(one => one === path || (path.endsWith('/') && one.startsWith(path))))
    await writeNotes($, at, cook.path, { mess, ignored: [...new Set([...known.ignored, ...made])].slice(0, MOST_IGNORED) })
  })
  return ran
}

const outputOf = ({ stdout, stderr }: Ran, lines: number): string => tail([stdout, stderr].filter(Boolean).join('\n'), lines)

/** Runs the prep command, once for every version of the project the copy has stood on. */
async function prepare($: Engine, at: At): Promise<void> {
  const { order, cook } = await need($, at)
  if (cook.isReady) return
  if (order.prep) {
    const ran = await runInCopy($, at, order.prep, { timeoutMs: PREP_MS })
    if (ran.exitCode !== 0) throw new Error(`Getting the copy ready failed (${order.prep}):\n${outputOf(ran, 8)}`)
  }
  await editCook($, at, one => ({ ...one, isReady: true }))
}

/** Shows a cook's work as it is now. The picture is taken by code, so it is what the files make and not what the cook says. */
export function takePlate($: Engine, at: At): Promise<{ plate: Plate; png?: string }> {
  return inCopy(at, () => onStove(() => plateUp($, at)))
}

async function plateUp($: Engine, at: At): Promise<{ plate: Plate; png?: string }> {
  const { order, cook } = await need($, at)
  const file = `${await ourFolder($, cook.path)}/plate.png`
  const { show } = commandsFor(order, cook)
  let ran: Ran | undefined
  if (show) {
    await mustBeAgreed($, at.orderId)
    if (await $.fs.exists(file)) await $.fs.remove(file)
    ran = await runInCopy($, at, show, { timeoutMs: SHOW_MS, env: { PLATE: file } })
  }
  const { tree } = await saveCopy($, at)
  const { cook: { changed, changedCount } } = await need($, at)
  const list = [...changed.map(({ path, added, removed }) => `${path}  +${added} -${removed}`), ...(changedCount > changed.length ? [`and ${changedCount - changed.length} more`] : [])]
  const plate: Plate = {
    at: await $.clock.now(),
    tree,
    isBad: ran !== undefined && ran.exitCode !== 0,
    text: ran ? outputOf(ran, 12) : list.join('\n') || 'No file has changed yet.',
  }
  let png: string | undefined
  if (show && (await $.fs.exists(file))) {
    const { size } = await $.fs.stat(file)
    const read = size > MOST_BYTES ? { trouble: `The picture is ${(size / 1024 / 1024).toFixed(1)} MB, too large to show. About 800x600 is right.` } : readPicture((png = (await $.fs.read(file, { as: 'bytes' })).base64))
    if (read.trouble === undefined) {
      plate.picture = { file, width: read.width, height: read.height, bytes: read.bytes }
      pictures.set(file, png!)
    } else {
      png = undefined
      plate.isBad = true
      plate.text = [read.trouble, plate.text].filter(Boolean).join('\n')
    }
  }
  if (ran && !plate.picture && !plate.isBad && /\bPLATE\b/.test(show!)) {
    plate.isBad = true
    plate.text = [plate.text, 'The show command made no picture.'].filter(Boolean).join('\n')
  }
  // Once there is a picture, what a browser grumbles about on the way to it is of no use to anyone.
  if (ran && plate.picture && !plate.isBad) plate.text = tail(ran.stdout, 12)
  if (ran && !plate.picture && !plate.text) plate.text = 'The show command printed nothing.'
  if ((await readOrder($))?.id === at.orderId) await editPlates($, plates => ({ ...plates, [at.id]: plate }))
  return { plate, ...(png ? { png } : {}) }
}

/** A plate's picture, read again from the copy when this process has not seen it yet. */
export async function pictureOf($: Engine, { picture }: Plate): Promise<string | undefined> {
  if (!picture) return undefined
  const held = pictures.get(picture.file)
  if (held) return held
  try {
    const { base64 } = await $.fs.read(picture.file, { as: 'bytes' })
    if (readPicture(base64).trouble !== undefined) return undefined
    pictures.set(picture.file, base64)
    return base64
  } catch {
    return undefined
  }
}

// ------------------------------------------------------------------- the cooks

/** Gives every free stove to the next cook in line, while there is heat for one. */
export async function fillStoves($: Engine): Promise<void> {
  let next: At[] = []
  await editOrder($, order => {
    next = []
    if (order?.stage !== 'cooking') return order
    let free = settings.atOnce - order.cooks.filter(isOut).length
    const share = spent(order) / order.cap
    return {
      ...order,
      cooks: order.cooks.map(cook => {
        if (cook.status !== 'waiting' || free <= 0) return cook
        // A cook that has begun may go on to the cap. A new one so close to it would only be cut off.
        if (share >= (cook.agentId ? 1 : LAST_CALL)) return { ...cook, note: 'Not enough heat left to start. Turn the heat up.' }
        free--
        next.push({ orderId: order.id, id: cook.id })
        return { ...omit(cook, 'note'), status: 'prepping' }
      }),
    }
  })
  for (const at of next) later($, () => cookUp($, at))
  watch($)
}

async function cookUp($: Engine, at: At): Promise<void> {
  const mine = Symbol(at.id)
  starts.set(keyOf(at), mine)
  try {
    // Its copy is its own from here until an agent works in it, so two starts never share one.
    await inCopy(at, async () => {
      if (!(await isMine($, at, mine))) return
      const { order, cook } = (await seat($, at))!
      if (!cook.path) await cutCopy($, at)
      else if (!rivalOf(order, cook)) await bringUp($, at)
      if (await isMine($, at, mine)) await prepare($, at)
      if (await isMine($, at, mine)) await sit($, at, mine)
    })
  } catch (error) {
    // Whoever stopped it, or started it again, does not wait for this one.
    if (!(await isMine($, at, mine))) return
    await editCook($, at, cook => ({ ...cook, status: 'failed', note: clip(explain(error), 600) }))
    await tell($, `${(await seat($, at))?.cook.name ?? 'A cook'} could not start. ${explain(error)}`, true)
    await fillStoves($)
  }
}

/** Whether this start is still the one that counts. */
async function isMine($: Engine, at: At, mine: symbol): Promise<boolean> {
  return starts.get(keyOf(at)) === mine && (await seat($, at))?.cook.status === 'prepping'
}

/** Gives a cook that is ready an agent: the one it had, or a new one. */
async function sit($: Engine, at: At, mine: symbol): Promise<void> {
  const { order, cook } = await need($, at)
  // Told from what is stored, so a start that failed on the way does not keep it from the next.
  const note = cook.mustFix.length && cook.beforeMerge ? mergeNote(cook.mustFix, cook.beforeMerge) : ''
  const words = [cook.toSay, note].filter(Boolean).join('\n\n')
  let agentId = cook.agentId
  hiring.add(mine)
  try {
    if (agentId === undefined || !(await say($, agentId, words || 'Go on where you were.'))) {
      const folder = folderOf({ order, cook })
      const text = [briefFor(order, cook, folder), cook.agentId ? 'Another cook worked on this before you, and its work is in your copy. Look at it first.' : '', words].filter(Boolean).join('\n\n')
      agentId = await hire($, text, `${cook.name}: ${cook.dish}`, folder)
    }
    const id = agentId
    const now = await $.clock.now()
    if (!(await isMine($, at, mine))) {
      // What it cost until it is cut counts all the same.
      await editCook($, at, one => ({ ...one, bills: { [id]: 0, ...one.bills } }))
      return await cut($, id)
    }
    let late = ''
    await editCook($, at, one => {
      // Words that came while the agent was started are in nobody's ears yet.
      late = one.toSay === cook.toSay ? '' : (one.toSay ?? '').slice(cook.toSay?.length ?? 0).trim()
      return {
        ...omit(one, 'toSay', 'note', 'endedAt', 'said', 'doing', 'asks', 'tasted'),
        agentId: id,
        bills: { [id]: 0, ...one.bills },
        startedAt: now,
        ...(one.mustFix.length ? { knowsConflict: true } : {}),
        status: 'cooking',
      }
    })
    if (late && !(await say($, id, late))) await editCook($, at, one => ({ ...one, toSay: late }))
  } finally {
    hiring.delete(mine)
  }
}

/** Gives an agent a message. Answers whether it got there. */
async function say($: Engine, agentId: string, text: string): Promise<boolean> {
  return (await $.session.send({ to: { agentId }, text }).catch(() => ({ isDelivered: false }))).isDelivered
}

/** Starts a cook and gives its id. */
async function hire($: Engine, prompt: string, description: string, cwd: string): Promise<string> {
  const { agentId, deny } = await $.agent.spawn({ prompt, description, subagentType: COOK, cwd })
  if (deny !== undefined) throw new Error(`Claude Code did not start this cook: ${deny}`)
  if (agentId) {
    hired.add(agentId)
    return agentId
  }
  // The engine names an agent only when it started it itself, so for one that something else stands for, as in a test, the list knows.
  const listed = (await $.agent.list()).findLast(one => one.type === COOK && one.cwd === cwd)
  if (!listed) throw new Error('Claude Code did not start this cook, and gave no reason.')
  hired.add(listed.id)
  return listed.id
}

async function cutCopy($: Engine, at: At): Promise<void> {
  let save = await refreshSave($)
  const { order, cook } = (await seat($, at)) ?? {}
  if (!order?.repo || !cook) return
  const { repo } = order
  // A take that starts late starts from where the kept one did, not from what the kept one made.
  const [first] = rivalOf(order, cook)?.landed ?? []
  if (first) save = await inGit(() => snapAt(runner($), repo, first.from))
  const folder = `${repo.root}/.claude/worktrees`
  if (!(await $.fs.exists(`${folder}/.gitignore`))) await $.fs.write(`${folder}/.gitignore`, '*\n')
  let path = `${folder}/megacook-${order.id}-${at.id}`
  // The conversation may have gone back to before this cook had a copy. That copy is left alone.
  for (let again = 2; await $.fs.exists(path); again++) path = `${folder}/megacook-${order.id}-${at.id}${again}`
  await inGit(() => makeCopy(runner($), repo, path, save.commit))
  notes.delete(keyOf(at))
  await $.fs.write(`${await ourFolder($, path)}/.gitignore`, '*\n')
  await editCook($, at, one => ({ ...one, path, base: save }))
}

/** Ends a subagent's turn at once. */
async function cut($: Engine, agentId: string): Promise<void> {
  try {
    await $.tool.call({ tool: 'TaskStop', task_id: agentId })
  } catch {
    // It had ended by itself.
  }
}

/** Takes a cook off the stove. Its copy stays as it is. */
export async function stopCook($: Engine, at: At, status: 'stopped' | 'fired', note?: string): Promise<void> {
  const { cook } = (await seat($, at)) ?? {}
  if (!cook) return
  if (status === 'fired' && isIn(cook)) throw new Error(`${cook.name}'s work is in your project. Take it back first.`)
  if (status === 'stopped' && !isGoing(cook)) throw new Error(`${cook.name} is not cooking.`)
  await editCook($, at, one => ({ ...omit(one, 'note', 'toSay', 'asks'), status, ...(note ? { note } : {}) }))
  if (cook.status === 'cooking' && cook.agentId) await cut($, cook.agentId)
  await fillStoves($)
}

/** Stops everyone. Answers whether there was anyone to stop. */
export async function stopAll($: Engine): Promise<boolean> {
  const order = await readOrder($)
  const going = order?.stage === 'cooking' ? order.cooks.filter(isGoing) : []
  // First the word, then the agents, so that nobody in line takes a stove that comes free.
  if (going.length) {
    await editOrder($, now => now && { ...now, cooks: now.cooks.map(cook => (going.some(({ id }) => id === cook.id) ? { ...omit(cook, 'note', 'asks', 'toSay'), status: 'stopped' } : cook)) })
  }
  // An agent may be at work for an order that a rewind of the conversation has taken away.
  const lost = (await $.agent.list()).filter(one => one.type === COOK && isRunning(one.taskStatus)).map(({ id }) => id)
  const out = new Set([...lost, ...going.flatMap(({ agentId, status }) => (agentId && status === 'cooking' ? [agentId] : []))])
  for (const agentId of out) await cut($, agentId)
  return going.length > 0 || out.size > 0
}

const isRunning = (taskStatus: string): boolean => ['pending', 'running', 'paused'].includes(taskStatus)

/** Gives a cook a word from the person: at its next step when it is at work, else as soon as a stove is free. */
export async function backToWork($: Engine, at: At, text: string): Promise<void> {
  const { order, cook } = (await seat($, at)) ?? {}
  if (!order || !cook) return
  if (order.stage !== 'cooking') throw new Error('This order is closed. Open it again first, on the wall or with /megacook reopen.')
  if (isHeatOff(order)) throw new Error('The heat is off. Turn it up first, on the wall or with /megacook cap <dollars>.')
  if (commandsOf(order).length) await mustBeAgreed($, order.id)
  const words = plain(text).trim()
  if (words.length > MOST_WORDS) throw new Error(`That is ${words.length} characters, and a cook can be told ${MOST_WORDS} at once. Put it in a file of the project, and name the file.`)
  if (cook.status === 'cooking' && cook.agentId) {
    if (!(await say($, cook.agentId, words))) throw new Error(`${cook.name} did not hear that. Stop it, and then send it back to work.`)
    return tell($, `${cook.name} hears that at its next step.`)
  }
  if ((cook.toSay?.length ?? 0) > MOST_WORDS) throw new Error(`${cook.name} has not started yet and has a lot to read already. Tell it the rest once it is cooking.`)
  // One that is still getting ready hears it when it starts.
  await editCook($, at, one => ({ ...omit(one, 'note'), status: isOut(one) ? one.status : 'waiting', toSay: [one.toSay, words].filter(Boolean).join('\n\n') }))
  await fillStoves($)
}

export const REHIRED = 'You were fired, and the person took it back. Look at what is in your copy, and go on where you were.'

export const OVERCOOKED = 'This is overcooked. Cut it down to the simplest version that gives the same result: take out what the ticket did not ask for, merge what is there twice, and keep what works working. Then put it on the plate again.'

// -------------------------------------------------------------- what they raise

const oneLine = (words: string): string => clip(plain(words).replace(/\s+/g, ' ').trim(), 120)

/** What a cook is about to do, for the wall. */
export async function noteDoing($: Engine, e: { agentId: string; tool: string; [key: string]: unknown }): Promise<void> {
  const found = await cookOf($, e.agentId)
  if (!found) return
  const { command, file_path: file, notebook_path: notebook, url } = e
  const own = String(file ?? notebook ?? '').replace(`${found.cook.path}/`, '')
  const words = EDITS[e.tool] ? `Writing ${own}` : e.tool === 'Read' ? `Reading ${own}` : command !== undefined ? `Running ${String(command)}` : url !== undefined ? `Reading ${String(url)}` : /plate$/.test(e.tool) ? 'Putting it on the plate' : `Using ${e.tool}`
  const doing = oneLine(words)
  if (doing !== found.cook.doing) await editCook($, found.at, cook => ({ ...cook, doing }))
}

/** A cook wants something that nobody has allowed yet. With several at work, the wall has to say whose question it is. */
export async function noteAsk($: Engine, agentId: string, tool: string, input: unknown): Promise<void> {
  const found = await cookOf($, agentId)
  if (!found) return
  const { command, file_path: file, url } = (input ?? {}) as Record<string, unknown>
  const words = command ?? [tool, file ?? url].filter(Boolean).join(' ')
  await editCook($, found.at, cook => ({ ...cook, asks: clip(plain(String(words)).replace(/\s+/g, ' '), 200) }))
}

/** It got its answer. */
export async function askIsOver($: Engine, agentId: string): Promise<void> {
  // The question came up while the call was under way, after this hook had looked at the order.
  const cook = (await orderNow($))?.cooks.find(one => one.agentId === agentId)
  if (cook?.asks !== undefined) await editOrder($, order => order && { ...order, cooks: order.cooks.map(one => (one.agentId === agentId ? omit(one, 'asks') : one)) })
}

/** A cook's turn is over. */
export async function turnOver($: Engine, { agentId, answer, reason }: { agentId: string; answer: string; reason: string }): Promise<void> {
  const found = await workerOf($, agentId)
  if (!found) return
  const { at, cook } = found
  const wasBraked = braked.delete(agentId)
  const now = await $.clock.now()
  await readBills($)
  await editCook($, at, one => {
    // One with a word still to hear goes on with that.
    const status = one.status !== 'cooking' ? one.status : wasBraked ? 'stopped' : reason === 'answer' ? (one.toSay ? 'waiting' : 'plated') : reason === 'aborted' ? 'stopped' : 'failed'
    const said = wasBraked ? undefined : clip(plain(answer).trim(), 1500)
    return {
      ...omit(one, 'doing', 'asks'),
      status,
      endedAt: now,
      ...(said ? { said } : {}),
      ...(wasBraked && status === 'stopped' ? { note: 'It was held back before its next step. Send it back to work to go on.' } : {}),
      ...(status === 'failed' ? { note: reason === 'refusal' ? 'The model refused to go on with this.' : 'The model could not be reached.' } : {}),
    }
  })
  await fillStoves($)
  if (cook.status === 'fired') return
  // What it made is looked at whatever the reason, so a cook that was cut off still has something to show.
  later($, async () => {
    try {
      const { tree } = await inCopy(at, () => saveCopy($, at))
      const plate = (await readPlates($))[at.id]
      if (!plate || plate.tree !== tree || plate.isBad) await takePlate($, at)
      const now = (await seat($, at))?.cook
      if (now?.status === 'plated' && settling.has(keyOf(at))) {
        if (now.mustFix.length) await tell($, `${cook.name} left git's conflict markers in ${some(now.mustFix.map(file => shortPath(file)), 5)}. Send it back to settle them.`, true)
        else if (settling.delete(keyOf(at))) await tell($, `${cook.name} settled it. Look at the result, and keep it if you still like it.`)
      }
    } catch (error) {
      // An order that is gone has no wall to say it on.
      if ((await readOrder($))?.id === at.orderId) throw error
    } finally {
      await callOut($, at)
    }
  })
}

/** Tells the person who is done, once the picture is there. */
async function callOut($: Engine, at: At): Promise<void> {
  const found = await seat($, at)
  // Whoever was stopped was stopped by the person, who knows.
  if (!found || found.cook.status === 'stopped' || found.cook.status === 'fired') return
  const { order, cook } = found
  if (order.cooks.some(one => isOut(one) || (one.status === 'waiting' && !one.note))) {
    if (cook.status === 'plated' && !(await isPanelOpen($))) $.ui.toast(`${cook.name} plated: ${cook.dish}`)
    return
  }
  // Two that finish at once both find that nobody is left.
  const call = [order.id, ...order.cooks.map(one => one.endedAt)].join(' ')
  if (call === lastCall) return
  lastCall = call
  const plated = order.cooks.filter(one => one.status === 'plated').length
  await $.ui.notify(`Megacook: ${order.title}. ${plated ? `${count(plated, 'plate is', 'plates are')} on the wall` : headline(order)}.`)
}

/** What a cook reads in place of an answer when no request may go out. */
export function halted(agentId: string, why: string): string {
  braked.add(agentId)
  return `[Megacook stopped this cook: ${why}. Nothing was done in this turn.]`
}

/**
 * Looked at before every request a cook makes. A reason to stop here means no
 * request goes out, so nothing more is spent.
 */
export async function brake($: Engine, agentId: string): Promise<string | undefined> {
  await readBills($)
  const found = await workerOf($, agentId)
  const stopped = (why: string) => halted(agentId, why)
  // Nobody would see what it costs, nor could stop it.
  if (!found) return (await isCook($, agentId)) ? stopped('it is on no order any more') : undefined
  const { order, cook, at } = found
  if (order.stage !== 'cooking') return stopped('the order is closed')
  if (cook.status === 'fired' || cook.status === 'stopped') return stopped('the person stopped it')
  if (isHeatOff(order)) {
    await editCook($, at, one => ({ ...one, status: 'cold', note: `The order reached its cap of ${money(order.cap)}.` }))
    return stopped(`the heat cap of ${money(order.cap)} was reached`)
  }
  // Someone else woke it, such as Claude with a message of its own.
  if (!isOut(cook)) {
    await editCook($, at, one => ({ ...omit(one, 'endedAt', 'note'), status: 'cooking' }))
    watch($)
  }
  return undefined
}

const EDITS: Record<string, string> = { Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path' }

/**
 * Where a file really is, with every link on the way followed, or nothing when
 * that can not be told. One that is not there yet goes by the nearest folder.
 */
async function realPath($: Engine, path: string): Promise<string | undefined> {
  const rest: string[] = []
  for (let at = path; at; at = at.slice(0, at.lastIndexOf('/'))) {
    const found = await $.fs.stat(at, { resolve: true }).catch(error => (/ failed: ENOENT$/.test(explain(error)) ? undefined : { realPath: undefined }))
    if (found) return found.realPath && [found.realPath, ...rest].join('/')
    rest.unshift(at.slice(at.lastIndexOf('/') + 1))
  }
  return undefined
}

/** Why a cook may not do this, or nothing. It keeps honest cooks on their own ground; it is no sandbox. */
export async function guard($: Engine, e: { agentId: string; tool: string; [key: string]: unknown }): Promise<string | undefined> {
  const found = await cookOf($, e.agentId)
  if (!found?.cook.path || !found.order.repo) return undefined
  const { order, cook, at } = found
  const { root } = order.repo!
  const path = cook.path!
  const folder = folderOf({ order, cook })
  const field = EDITS[e.tool]
  if (field) {
    const file = resolve(folder, String(e[field] ?? ''))
    const [real, home] = isInside(path, file) && !String(e[field]).startsWith('~') ? [await realPath($, file), await realPath($, path)] : []
    if (!real || !home || real === home || !isInside(home, real)) return `That is outside your copy. Yours is ${path}. The other files belong to the person or to another cook.`
    // What a cook writes is its own, also when a command of the ticket had left the file.
    const own = file.slice(path.length + 1)
    written.get(keyOf(at))?.add(own)
    const { mess, ignored } = await readNotes($, at, path)
    if (mess[own] || ignored.includes(own)) await writeNotes($, at, path, { mess: omit(mess, own), ignored: ignored.filter(one => one !== own) })
  }
  if (e.tool === 'Bash') {
    const command = String(e.command ?? '')
    if (Object.values(commandsFor(order, cook)).includes(command)) return undefined
    const verb = sharedGit(command)
    if (verb) return `git ${verb} reaches past your copy into the person's repository. Megacook saves your work by itself.`
    if (usesGitHub(command)) return 'Cooks do not touch GitHub.'
    const mine = `Your copy of the project is ${path}, and your commands have to stay in it.`
    if (namesProject(command, root, path)) return `That is the person's own project. ${mine}`
    for (const away of climbs(command, folder)) {
      // Close by lie only the other copies. What is not there is more likely a path in some text, such as an import.
      if (!isInside(path, away) && (!isInside(`${root}/.claude`, away) || (await $.fs.exists(away)))) return `That leads to ${away}, outside your copy. ${mine}`
    }
  }
  return undefined
}

/** What cooks put behind a check to see how it ended, such as `&& echo PASS` or `; echo "exit: $?"`. */
const SAYS_SO = /^ *(?:&&|;) *echo (["']?)[\w .:=-]*(?:\$\?)?\1 *$/

/** Whether the person said yes to this very command when they read the ticket. A word on how it ended may follow it. */
export async function isAgreed($: Engine, agentId: string, command: unknown): Promise<boolean> {
  const found = await cookOf($, agentId)
  if (!found || (await readAgreed($)) !== found.order.id) return false
  const words = String(command)
  // One that counts on what Megacook sets is another command without it: "$PROJECT/dist" would be /dist.
  return Object.values(commandsFor(found.order, found.cook)).some(agreed => agreed !== undefined && !needsUs(agreed) && (words === agreed || (words.startsWith(agreed) && SAYS_SO.test(words.slice(agreed.length)))))
}

// ------------------------------------------------------------------- the clock

/** Reads what each cook costs, and what it is at. */
async function readBills($: Engine): Promise<void> {
  const agents = new Map((await $.agent.list()).map(agent => [agent.id, agent]))
  await editOrder($, order => {
    if (!order) return order
    let isNews = false
    const cooks = order.cooks.map(cook => {
      // Every agent it ever had, since one that was cut may still have cost something at the end.
      const bills = Object.fromEntries(Object.entries(cook.bills).map(([id, usd]) => [id, Math.max(agents.get(id)?.cost?.usd ?? 0, usd)]))
      const agent = cook.agentId ? agents.get(cook.agentId) : undefined
      // The engine sums up what an agent does every half a minute or so. A new sum is worth more than the last step.
      const isSummed = agent !== undefined && cook.status === 'cooking' && agent.label !== agent.description && agent.label !== labels.get(agent.id)
      if (isSummed) labels.set(agent.id, agent.label)
      if (!isSummed && Object.entries(bills).every(([id, usd]) => usd === cook.bills[id])) return cook
      isNews = true
      return { ...cook, bills, ...(isSummed ? { doing: oneLine(agent.label) } : {}) }
    })
    return isNews ? { ...order, cooks } : order
  })
}

/** Keeps the wall current while a cook is out. */
export function watch($: Engine): void {
  if (isPolling) return
  isPolling = true
  later($, () => look($))
}

async function look($: Engine): Promise<void> {
  let isMore = true
  try {
    const isShown = await isPanelOpen($)
    if (isShown !== (await readIsOpen($))) await editIsOpen($, () => isShown)
    const at = await $.clock.now()
    await editNow($, () => at)
    await readBills($)
    await findMissing($)
    const order = await readOrder($)
    isMore = order?.stage === 'cooking' && order.cooks.some(isOut)
  } catch {
    // The next look may go better, and what a cook costs is also read before each of its requests.
  }
  if (isMore) later($, () => look($), POLL_MS)
  else isPolling = false
}

/** A cook whose agent is over, and whose last word never came, is not cooking. */
async function findMissing($: Engine): Promise<void> {
  const order = await readOrder($)
  const agents = await $.agent.list()
  for (const { id, agentId, status } of order?.cooks ?? []) {
    if (status !== 'cooking' || !agentId) continue
    const agent = agents.find(one => one.id === agentId)
    if (agent && isRunning(agent.taskStatus)) {
      missed.delete(agentId)
      continue
    }
    const times = (missed.get(agentId) ?? 0) + 1
    missed.set(agentId, times)
    if (times < MOST_MISSED) continue
    missed.delete(agentId)
    const at = { orderId: order!.id, id }
    await editCook($, at, cook => (cook.status === 'cooking' ? { ...cook, status: 'stopped', note: 'Its agent went away.' } : cook))
    later($, () => inCopy(at, () => saveCopy($, at)))
    await fillStoves($)
  }
}

// ------------------------------------------------------------------- keeping it

/** Why nothing of a cook's can be kept right now, or nothing. Asked before getting in line, which can take as long as a prep command. */
function notNow({ order, cook }: Seat): string | undefined {
  if (isOut(cook)) return `${cook.name} is still at it. Stop it first, or wait until it has plated.`
  if (cook.status === 'fired') return `${cook.name} is fired. Rehire it first.`
  const other = rivalOf(order, cook)
  return other && `${other.name}'s version is in your project. Take that one back first, then keep this one.`
}

/** Lands a cook's work in the project. */
export function keepIt($: Engine, at: At, how: { isForced?: boolean } = {}): Promise<void> {
  return onPass(async () => {
    const why = notNow(await need($, at))
    if (why) throw new Error(why)
    await inCopy(at, () => keep($, at, how))
  })
}

async function keep($: Engine, at: At, { isForced = false }: { isForced?: boolean }): Promise<void> {
  const { order, cook: before } = await need($, at)
  const why = notNow({ order, cook: before })
  if (why) throw new Error(why)
  const { name } = before
  const { repo } = order

  const caught = await bringUp($, at)
  if (caught?.conflicts.length) {
    const trouble = `${name}'s work and the project disagree about ${some(caught.conflicts.map(file => shortPath(file)), 5)}, and ${name} has to settle that.`
    try {
      await backToWork($, at, 'The person likes this and wants to keep it. First it has to fit the project as it is now.')
    } catch (error) {
      throw new Error(`${trouble} ${explain(error)} Nothing in your project has changed.`)
    }
    settling.add(keyOf(at))
    throw new Error(`${trouble} It does that in its copy now. Nothing in your project has changed.`)
  }
  const work = await saveCopy($, at)
  const { cook } = await need($, at)
  if (cook.mustFix.length) throw new Error(`${name} has not settled ${some(cook.mustFix.map(file => shortPath(file)), 5)} with your project yet. Send it back to do that.`)
  if (!cook.changedCount) {
    if (!caught?.hadWork || isIn(cook)) throw new Error(`${name} has changed nothing that is not in your project already.`)
    // It landed before, and the conversation went back to a time when it had not. Written down, it can be taken back.
    await noteKept($, at, caught.before)
    return tell($, `${name}'s work is in your project already.`)
  }

  // A person may overrule a taste test they have read the end of, and only for the work it was about.
  const { taste } = commandsFor(order, cook)
  if (taste && !(isForced && cook.tasted?.tree === work.tree)) {
    await prepare($, at)
    const ran = await onStove(() => runInCopy($, at, taste, { timeoutMs: TASTE_MS }))
    if (ran.exitCode !== 0) {
      await editCook($, at, one => ({ ...one, tasted: { tree: work.tree, text: tail(outputOf(ran, 20), 20, 1000) } }))
      throw new Error(`${name}'s work failed the taste test, so it was not kept. Nothing in your project has changed. Its page and /megacook status say what the test printed, and /megacook keep ${at.id} anyway overrules it.`)
    }
  }
  // The test may take minutes, in which the person may have thought better of it.
  const now = await seat($, at)
  if (now?.cook.status !== before.status || now.order.stage !== order.stage) throw new Error(`Nothing was kept, since ${name} was stopped, fired or sent back meanwhile.`)

  const save = await refreshSave($)
  const landed = { from: cook.base.commit, to: work.commit }
  const run = runner($)
  await inGit(async () => land(run, repo, await placeOf(run, repo.root, order.id), { now: save, ...landed })).catch(error => {
    throw error instanceof Clash ? new Error(`Your project has just changed in the same lines (${some(error.files.map(file => shortPath(file)), 5)}), so nothing was kept. Keep it once more, and ${name} gets to settle that.`) : error
  })
  await noteKept($, at, landed)
  await refreshSave($)
  const many = cook.changedCount
  await tell($, `It cooked. ${count(many, 'file')} of ${name}'s ${many === 1 ? 'is' : 'are'} in your project, not committed yet.${cook.unlanded ? ` This did not come along, since git ignores it or it has a git of its own: ${cook.unlanded.join(', ')}. It is still in the copy.` : ''}`)
}

/** Writes down what landed, and lets the other takes rest. */
async function noteKept($: Engine, at: At, landed: { from: string; to: string }): Promise<void> {
  const { order, cook } = await need($, at)
  // Undoing it needs both save points, long after the cook has moved on to others.
  await inGit(() => pin(runner($), order.repo.root, `refs/megacook/${at.orderId}/landed-${at.id}-${(cook.landed?.length ?? 0) + 1}`, landed.to))
  await editCook($, at, one => ({ ...omit(one, 'note', 'tasted', 'isStuck'), status: 'kept', landed: [...(one.landed ?? []), landed] }))
  if (order.kind !== 'takes') return
  // The choice is made, so the others need not go on.
  for (const one of (await readOrder($))?.cooks ?? []) {
    if (one.id !== at.id && isGoing(one)) await stopCook($, { orderId: at.orderId, id: one.id }, 'stopped', `${cook.name}'s version was kept.`)
  }
}

/**
 * Takes what a cook landed last out of the project again, or all it ever landed.
 * Forced, it leaves the files as they are and only strikes them off the wall.
 */
export function takeBack($: Engine, at: At, how: { isAll?: boolean; isForced?: boolean } = {}): Promise<void> {
  return onPass(async () => {
    const { cook } = await need($, at)
    if (!isIn(cook)) throw new Error(`Nothing of ${cook.name}'s is in your project.`)
    if (cook.status === 'prepping') throw new Error(`${cook.name} is just getting ready. Try again in a moment.`)
    await inCopy(at, () => undo($, at, how))
  })
}

async function undo($: Engine, at: At, { isAll = false, isForced = false }: { isAll?: boolean; isForced?: boolean }): Promise<void> {
  const { order: { repo }, cook: { landed: all = [], name } } = await need($, at)
  const run = runner($)
  let isGone = false
  for (const landed of all.slice(isAll ? 0 : -1).reverse()) {
    if (!isForced) {
      const now = await refreshSave($)
      const taken = await inGit(async () => land(run, repo, await placeOf(run, repo.root, at.orderId), { now, from: landed.to, to: landed.from })).catch(error => {
        if (!(error instanceof Clash)) throw error
        return error
      })
      if (taken instanceof Clash) {
        await editCook($, at, one => ({ ...one, isStuck: true }))
        throw new Error(`Your project has other changes by now in the same lines as ${name}'s work (${some(taken.files.map(file => shortPath(file)), 5)}), so it was not taken out. Nothing was changed. /megacook undo ${at.id} anyway leaves those files as they are and only strikes it off the wall.`)
      }
      isGone ||= taken
      const { cook } = await need($, at)
      // A copy that has caught up since builds on that work, and would lose it at the next catching up.
      if (cook.base.commit !== landed.from) {
        const base = await inGit(() => without(run, repo, { ...landed, base: cook.base, ref: `refs/megacook/${at.orderId}/base-${at.id}` }))
        await editCook($, at, one => ({ ...one, base }))
      }
    }
    await editCook($, at, one => {
      const left = (one.landed ?? []).slice(0, -1)
      return { ...omit(one, 'isStuck'), landed: left, ...(one.status === 'kept' && !left.length ? { status: 'plated' as const } : {}) }
    })
  }
  await refreshSave($)
  await tell($, isForced ? `${name}'s work is off the wall as kept. Its files in your project are as they were.` : isGone ? `${name}'s work is out of your project again. Its copy still has it.` : `Nothing of ${name}'s was left in your project. Its copy still has it.`)
}

// ------------------------------------------------------------- one cook, by name

type Tending = { label: string; job: () => Promise<unknown> } | { text: string }

/**
 * A thing to do to one cook or with the cap, such as `keep miso`, `tell miso
 * less blue` or `cap 5`. Words that only begin like one are an order, unless
 * cooks are at work: then somebody means them, and has to hear how it is said.
 */
export async function readTending($: Engine, words: string): Promise<Tending | undefined> {
  const [, said = '', name = '', rest = ''] = /^(keep|undo|tell|stop|fire|rehire|cap)(?:\s+(\S+?)[:,.!]*(?:\s+([\s\S]+))?)?$/i.exec(words) ?? []
  const verb = said.toLowerCase()
  if (!verb) return undefined
  const order = await readOrder($)
  if (verb === 'cap') {
    const dollars = words.slice(3).trim().replace(/^(?:to|at)\s+/i, '')
    if (/^\$?\s*[\d.,]+\s*(?:\$|dollars?|usd)?$/i.test(dollars)) return { text: await changeCap($, dollars) }
    return !dollars || isOpen(order) ? { text: `Say it as /megacook cap 5. It takes up to ${HIGHEST_CAP} dollars.` } : undefined
  }
  const how = `/megacook ${verb} <cook>${verb === 'tell' ? ' <what to change>' : ''}`
  const cook = order && order.stage !== 'ticket' ? order.cooks.find(({ id }) => id === name.toLowerCase()) : undefined
  if (!order || !cook) {
    if (!name) return { text: order && order.stage !== 'ticket' ? `Say it as ${how}. The cooks are ${names(order.cooks)}.` : `Say it as ${how}, once cooks are at work.` }
    return isOpen(order) ? { text: `No cook is called ${clip(plain(name), 40)}. The cooks are ${names(order.cooks)}.` } : undefined
  }
  const at = { orderId: order.id, id: cook.id }
  const more = rest.toLowerCase().replace(/[.!]+$/, '')
  const isForced = more === 'anyway' && (verb === 'keep' || verb === 'undo')
  if (verb !== 'tell' && !isForced && !['', 'now', 'please'].includes(more)) return isOpen(order) ? { text: `Say it as /megacook ${verb} ${cook.id}.` } : undefined
  switch (verb) {
    case 'keep': return { label: isForced ? `Putting ${cook.name}'s version in your project` : `Trying ${cook.name}'s version, then putting it in your project`, job: () => keepIt($, at, { isForced }) }
    case 'undo': return { label: `Taking ${cook.name}'s work out of your project`, job: () => takeBack($, at, { isForced }) }
    case 'stop': return { label: `Stopping ${cook.name}`, job: () => stopCook($, at, 'stopped') }
    case 'fire': return { label: `Letting ${cook.name} go`, job: () => stopCook($, at, 'fired') }
    case 'rehire':
      if (cook.status !== 'fired') return { text: `${cook.name} is not fired.` }
      return { label: `Getting ${cook.name} back`, job: () => backToWork($, at, REHIRED) }
    default:
      if (!rest) return { text: `Say what: /megacook tell ${cook.id} <what to change>` }
      return { label: `Telling ${cook.name}`, job: () => backToWork($, at, rest) }
  }
}

// ----------------------------------------------------------- closing and cleaning

export async function closeOrder($: Engine): Promise<void> {
  await stopAll($)
  await editOrder($, order => order && { ...order, stage: 'done' })
  await loadLeftovers($)
}

/** Opens a closed order again. Nobody starts by it. */
export async function reopen($: Engine): Promise<boolean> {
  let isDone = false
  await editOrder($, order => ((isDone = order?.stage === 'done') ? { ...order!, stage: 'cooking' } : order))
  return isDone
}

export async function tearUp($: Engine): Promise<void> {
  await editOrder($, order => (order?.stage === 'ticket' ? null : order))
}

/** What `/megacook close` does, and what it says. */
export async function shutKitchen($: Engine): Promise<string> {
  const order = await readOrder($)
  await hush($)
  if (!order || order.stage === 'done') return 'No order is open.'
  if (order.stage === 'ticket') {
    await tearUp($)
    return 'The ticket is torn up. Nothing had started.'
  }
  await closeOrder($)
  return 'The kitchen is closed. The copies stay until you clean up with /megacook clean.'
}

export async function loadLeftovers($: Engine): Promise<void> {
  const order = await readOrder($)
  const run = runner($)
  const repo = order?.repo ?? (await findRepo(run, await $.session.root()))
  const found = repo ? await inGit(() => leftovers(run, repo)) : []
  await editLeftovers($, () => found.map(({ orderId, paths }) => ({ orderId, copies: paths, isThis: orderId === order?.id })).sort((one, other) => Number(other.isThis) - Number(one.isThis)))
}

/** Deletes one order's copies and save points, for good. */
export async function cleanUp($: Engine, orderId: string): Promise<void> {
  const order = await readOrder($)
  const run = runner($)
  const repo = order?.repo ?? (await findRepo(run, await $.session.root()))
  if (!repo) throw new Error('There is no git repository here to clean.')
  if (order?.id === orderId) await stopAll($)
  const copies = await inGit(async () => {
    const mine = (await leftovers(run, repo)).find(one => one.orderId === orderId)
    if (!mine) return 0
    await sweep(run, repo, mine)
    return mine.paths.length
  })
  if (order?.id === orderId) {
    await editOrder($, () => null)
    await editPlates($, () => ({}))
  }
  pictures.clear()
  for (const key of notes.keys()) if (key.startsWith(`${orderId}/`)) notes.delete(key)
  await loadLeftovers($)
  await tell($, `${count(copies, 'copy', 'copies')} and the save points of that order are gone. What you kept is still in your project.`)
}

// ----------------------------------------------------------- coming and going

/** Looks at what is there when a session starts, when the mod reloads, or when another conversation takes over in this window. */
export async function settleIn($: Engine): Promise<void> {
  const order = await readOrder($)
  if (!order || order.stage === 'ticket') return
  for (const { bills } of order.cooks) for (const id of Object.keys(bills)) hired.add(id)
  const agents = new Map((await $.agent.list()).map(agent => [agent.id, agent]))
  const isAt = ({ agentId }: Cook) => agentId !== undefined && isRunning(agents.get(agentId)?.taskStatus ?? '')
  // The yes to its commands lives as long as the session. Without it the order has come back with another one.
  const isAnother = (await readAgreed($)) !== order.id
  const gone: At[] = []
  await editOrder($, now => now && {
    ...now,
    cooks: now.cooks.map(cook => {
      // The engine counts from zero in a new process, so what was spent by agents it does not know is kept apart.
      const bills: Record<string, number> = {}
      for (const [id, usd] of Object.entries(cook.bills)) {
        const key = agents.has(id) ? id : 'before'
        bills[key] = (bills[key] ?? 0) + usd
      }
      const one: Cook = { ...cook, bills }
      // A reload only takes away what was on its way: those in line stay there, and one that got ready gets in line again.
      if (!isAnother && (cook.status === 'waiting' || cook.status === 'prepping')) return { ...one, status: 'waiting' }
      if (!isGoing(cook) || cook.status === 'cold' || isAt(cook)) return one
      gone.push({ orderId: now.id, id: cook.id })
      return { ...omit(one, 'asks', 'doing'), status: 'stopped', note: 'It stopped when the session closed. Its copy is as it left it.' }
    }),
  })
  // It may have written more since it was last looked at, and nobody should delete that without knowing.
  for (const at of gone) if ((await seat($, at))?.cook.path) later($, () => inCopy(at, () => saveCopy($, at)))
  if (isAnother) watch($)
  else await fillStoves($)
}

/** Another conversation takes over in this window, so nobody will look at these cooks. */
export async function leave($: Engine): Promise<void> {
  const order = await readOrder($)
  await editAgreed($, () => null)
  seenId = undefined
  for (const { agentId, status } of order?.cooks ?? []) if (agentId && status === 'cooking') await cut($, agentId)
}
