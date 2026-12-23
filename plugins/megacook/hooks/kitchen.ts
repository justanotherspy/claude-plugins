/**
 * Runs the order: cuts a copy of the project for each cook, starts and stops
 * them, plates what they make, watches the heat, and lands what is kept.
 *
 * Three lines keep things from running into each other: one for git, one for the
 * ticket's show and taste commands, which may want the same screen, and one for
 * what lands in the project.
 */

import { MOST_BYTES, readPicture } from '../lib/plate.ts'
import {
  addMess, catchUp, changes, findRepo, gitTrouble, land, leftovers, makeCopy, makeRepo, messAfter, placeOf, saveTrouble, snap, snapAt, sweep, treeOf, unsettled, without,
  type Ran, type Run,
} from '../lib/git.ts'
import {
  briefFor, clip, commandsFor, count, covers, describe, HIGHEST_CAP, isHeatOff, isIn, isOut, LAST_CALL, mergeNote, money, newOrder, plain, readCap, readTicket, spent, tail,
} from '../lib/ticket.ts'
import type { Cook, MegacookPage, Mess, Order, Plate, Snap } from '../types'
import {
  editAgreed, editBusy, editIsOpen, editLeftovers, editNotice, editNow, editOrder, editPage, editPlates, readAgreed, readIsOpen, readOrder, readPlates, type Engine,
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

export const settings = { cap: 10, atOnce: 3, model: 'inherit' }

/** Which cook of which order. A slow job must not write to the order that came after its own. */
type At = { orderId: string; id: string }
type Seat = { order: Order; cook: Cook }

// This window's own notes. They start over when the mod reloads.
const messes = new Map<string, Mess>()
/** Files a cook wrote itself while one of the ticket's commands ran in its copy. */
const written = new Map<string, Set<string>>()
const pictures = new Map<string, string>()
const braked = new Set<string>()
const missed = new Map<string, number>()
/** Cooks that settle a conflict with the project because the person wanted to keep their work. */
const settling = new Set<string>()
const doing: string[] = []
const labels = new Map<string, string>()
let isPolling = false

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
export async function tell($: Engine, text: string, isBad = false): Promise<void> {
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

export async function show($: Engine, page: MegacookPage = { at: 'wall' }): Promise<boolean> {
  await editPage($, () => page)
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'Megacook', focus: true, closeOnEscape: true, rows: 24 })
  await editIsOpen($, () => isPlaced)
  return isPlaced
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

async function need($: Engine, at: At): Promise<Seat & { cook: Cook & { path: string; base: Snap } }> {
  const found = await seat($, at)
  if (!found?.cook.path || !found.cook.base) throw new Error('There is no copy to work with.')
  return found as Seat & { cook: Cook & { path: string; base: Snap } }
}

async function editCook($: Engine, { orderId, id }: At, edit: (cook: Cook) => Cook): Promise<void> {
  await editOrder($, order => (order?.id === orderId ? { ...order, cooks: order.cooks.map(cook => (cook.id === id ? edit(cook) : cook)) } : order))
}

async function cookOf($: Engine, agentId: string): Promise<(Seat & { at: At }) | undefined> {
  const order = await readOrder($)
  const cook = order?.cooks.find(one => one.agentId === agentId)
  return order && cook ? { order, cook, at: { orderId: order.id, id: cook.id } } : undefined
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

const isOpen = (order: Order | null): order is Order => order?.stage === 'cooking' && order.cooks.some(cook => cook.status !== 'kept' && cook.status !== 'fired')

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
  const id = `${(await $.clock.now()).toString(36)}`
  await editOrder($, () => ({ ...newOrder(ticket, { id, cap: settings.cap }), ...(repo ? { repo } : { isNew: true }) }))
  await editPlates($, () => ({}))
  await editAgreed($, () => null)
  await hush($)
  const isShown = await show($)
  return `The ticket is up${isShown ? ' on the wall' : ''}. Nothing has started: the person reads it, and ${isShown ? 'presses "Let them cook" or types /megacook go' : 'types /megacook go'}. Tell them in one line that it is up, and stop there. Do not make any of it yourself.${ticket.show || ticket.dishes.some(dish => dish.show) ? '' : ' It has no show command, so the wall can show no pictures of the work.'}`
}

/** The person said yes to what the ticket says. */
export async function letThemCook($: Engine): Promise<void> {
  const order = await readOrder($)
  if (!order || order.stage === 'done') throw new Error('There is no ticket up.')
  if (order.stage === 'cooking') {
    // An order that came back with a resumed conversation. Its cooks wait to be sent back one by one.
    await editAgreed($, () => order.id)
    const plates = await readPlates($)
    for (const { id, work, status } of order.cooks) {
      // Whoever worked on before this could not have its picture taken.
      if (work && status === 'plated' && plates[id]?.tree !== work.tree) later($, () => takePlate($, { orderId: order.id, id }))
    }
    return
  }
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
  await editOrder($, now => (now?.id === order.id ? { ...now, repo, stage: 'cooking' } : now))
  await editAgreed($, () => order.id)
  await refreshSave($)
  await go($, { at: 'wall' })
  await fillStoves($)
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
export async function turnUp($: Engine, cap?: number): Promise<void> {
  await editOrder($, now => now && {
    ...now,
    cap: cap ?? nextCap(now),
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
    const mess = await readMess($, at, cook.path)
    const work = await snap(run, await placeOf(run, cook.path, at.orderId), { ref: refOf(at), message: `megacook: ${cook.name}`, parent: cook.base, mess })
    const changed = await changes(run, cook.path, cook.base.commit, work.commit)
    const mustFix = await unsettled(run, cook.path, work.commit, cook.mustFix)
    const strays = order.kind === 'stations' ? changed.map(({ path }) => path).filter(path => !covers(cook.files, path)) : []
    await editCook($, at, now => ({ ...now, work, changed: changed.slice(0, 200), strays: strays.slice(0, 50), mustFix, left: Object.keys(mess).length }))
    return work
  })
}

/** Puts the newest version of the project under a cook's work. Answers with what the cook has to settle. */
async function bringUp($: Engine, at: At): Promise<string | undefined> {
  const save = await refreshSave($)
  const work = await saveCopy($, at)
  const { cook } = await need($, at)
  if (cook.base.tree === save.tree) return undefined
  const run = runner($)
  const conflicts = await inGit(async () => {
    const caught = await catchUp(run, cook.path, { work, save, ref: refOf(at) })
    await writeMess($, at, cook.path, await messAfter(run, cook.path, await readMess($, at, cook.path), caught.merged.commit))
    const mustFix = [...new Set([...cook.mustFix, ...caught.conflicts])]
    await editCook($, at, now => ({ ...omit(now, 'tasted'), base: save, work: caught.merged, mustFix }))
    return caught.conflicts
  })
  await editCook($, at, now => omit(now, 'isReady'))
  return conflicts.length ? mergeNote(conflicts, work.commit) : undefined
}

// ---------------------------------------------------------------- the commands

const messFile = (path: string): string => `${path}/.megacook/mess.json`

async function readMess($: Engine, at: At, path: string): Promise<Mess> {
  const held = messes.get(keyOf(at))
  if (held) return held
  const mess = await $.fs.read(messFile(path)).then(text => JSON.parse(text) as Mess).catch(() => ({}))
  messes.set(keyOf(at), mess)
  return mess
}

async function writeMess($: Engine, at: At, path: string, mess: Mess): Promise<void> {
  messes.set(keyOf(at), mess)
  await $.fs.write(messFile(path), JSON.stringify(mess))
}

/** Nothing on a ticket runs before the person has read it in this session. */
async function mustBeAgreed($: Engine, { orderId }: At): Promise<void> {
  if ((await readAgreed($)) !== orderId) throw new Error('This order came back with the conversation. Read its commands on the wall and carry on there first.')
}

/** Runs one of the ticket's commands in a cook's copy, and notes the files it leaves as nobody's work. */
async function runInCopy($: Engine, at: At, command: string, { timeoutMs, env = {} }: { timeoutMs: number; env?: Record<string, string> }): Promise<Ran> {
  await mustBeAgreed($, at)
  const run = runner($)
  const { order, cook } = await need($, at)
  await $.fs.write(`${cook.path}/.megacook/.gitignore`, '*\n')
  const place = await inGit(() => placeOf(run, cook.path, at.orderId))
  const before = await inGit(() => treeOf(run, place))
  const own = new Set<string>()
  written.set(keyOf(at), own)
  const { enabled } = ((await $.settings.read({ key: 'sandbox' })) ?? {}) as { enabled?: boolean }
  let ran: Ran
  try {
    ran = await $.process.run(['sh', '-c', command], {
      cwd: folderOf({ order, cook }),
      env: { PROJECT: order.repo?.root ?? '', PORT: String(FIRST_PORT + 10 * order.cooks.indexOf(cook)), ...env },
      timeoutMs,
      // Where the person has their agents' commands in a sandbox, these stay in it as well.
      ...(enabled === true ? { sandbox: true as const } : {}),
    })
  } catch (error) {
    ran = { exitCode: 124, stdout: '', stderr: `${explain(error)}\nIt may take ${timeoutMs / 1000} seconds. If it starts a server, it has to stop it too, and send its output to /dev/null.` }
  }
  written.delete(keyOf(at))
  await inGit(async () => {
    const mess = await addMess(run, cook.path, await readMess($, at, cook.path), before, await treeOf(run, place))
    for (const path of own) delete mess[path]
    await writeMess($, at, cook.path, mess)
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
export async function takePlate($: Engine, at: At): Promise<{ plate: Plate; png?: string }> {
  return onStove(async () => {
    const { order, cook } = await need($, at)
    const file = `${cook.path}/.megacook/plate.png`
    const { show } = commandsFor(order, cook)
    let ran: Ran | undefined
    if (show) {
      await mustBeAgreed($, at)
      if (await $.fs.exists(file)) await $.fs.remove(file)
      ran = await runInCopy($, at, show, { timeoutMs: SHOW_MS, env: { PLATE: file } })
    }
    const { tree } = await saveCopy($, at)
    const { cook: now } = await need($, at)
    const plate: Plate = {
      at: await $.clock.now(),
      tree,
      isBad: ran !== undefined && ran.exitCode !== 0,
      text: ran ? outputOf(ran, 12) : now.changed.slice(0, 12).map(({ path, added, removed }) => `${path}  +${added} -${removed}`).join('\n') || 'No file has changed yet.',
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
  })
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
  const isStill = async () => (await seat($, at))?.cook.status === 'prepping'
  try {
    let note: string | undefined
    const first = await seat($, at)
    if (!first || first.cook.status !== 'prepping') return
    if (!first.cook.path) await cutCopy($, at)
    else if (!rivalOf(first.order, first.cook)) note = await bringUp($, at)
    await prepare($, at)
    if (!(await isStill())) return

    const { order, cook } = await need($, at)
    const words = [cook.toSay, note].filter(Boolean).join('\n\n')
    let agentId = cook.agentId
    const isBack = agentId !== undefined && (await $.session.send({ to: { agentId }, text: words || 'Go on where you were.' }).catch(() => ({ isDelivered: false }))).isDelivered
    if (!isBack) {
      const text = [briefFor(order, cook, folderOf({ order, cook })), cook.agentId ? 'Another cook worked on this before you, and its work is in your copy. Look at it first.' : '', words].filter(Boolean).join('\n\n')
      agentId = await hire($, text, `${cook.name}: ${cook.dish}`, folderOf({ order, cook }))
    }
    const isWanted = await isStill()
    const now = await $.clock.now()
    await editCook($, at, one => ({
      ...omit(one, 'toSay', 'note', 'endedAt', 'said', 'doing', 'asks', 'tasted'),
      agentId: agentId!,
      bills: { [agentId!]: 0, ...one.bills },
      startedAt: now,
      ...(one.status === 'prepping' ? { status: 'cooking' as const } : {}),
    }))
    if (!isWanted) await cut($, agentId!)
  } catch (error) {
    if (await isStill()) await editCook($, at, cook => ({ ...cook, status: 'failed', note: explain(error) }))
    await tell($, `${(await seat($, at))?.cook.name ?? 'A cook'} could not start. ${explain(error)}`, true)
    await fillStoves($)
  }
}

/** Starts a cook and gives its id. */
async function hire($: Engine, prompt: string, description: string, cwd: string): Promise<string> {
  const { agentId, deny } = await $.agent.spawn({ prompt, description, subagentType: COOK, cwd })
  if (deny !== undefined) throw new Error(`Claude Code did not start this cook: ${deny}`)
  if (agentId) return agentId
  // The engine names an agent only when it started it itself, so for one that something else stands for, as in a test, the list knows.
  const listed = (await $.agent.list()).findLast(one => one.type === COOK && one.cwd === cwd)
  if (!listed) throw new Error('Claude Code did not start this cook, and gave no reason.')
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
  const path = `${folder}/megacook-${order.id}-${at.id}`
  await inGit(() => makeCopy(runner($), repo, path, save.commit))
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
  const found = await seat($, at)
  if (!found) return
  if (status === 'fired' && isIn(found.cook)) throw new Error(`${found.cook.name}'s work is in your project. Take it back first.`)
  await editCook($, at, cook => ({ ...omit(cook, 'note', 'toSay', 'asks'), status, ...(note ? { note } : {}) }))
  if (found.cook.status === 'cooking' && found.cook.agentId) await cut($, found.cook.agentId)
  await fillStoves($)
}

export async function stopAll($: Engine): Promise<void> {
  const order = await readOrder($)
  if (!order) return
  const out = order.cooks.filter(cook => isOut(cook) || cook.status === 'waiting')
  // First the word, then the agents, so that nobody in line takes a stove that comes free.
  await editOrder($, now => now && { ...now, cooks: now.cooks.map(cook => (out.some(({ id }) => id === cook.id) ? { ...omit(cook, 'note', 'asks'), status: 'stopped' } : cook)) })
  for (const { agentId, status } of out) if (agentId && status === 'cooking') await cut($, agentId)
}

/** Gives a cook a word from the person: at its next step when it is at work, else as soon as a stove is free. */
export async function backToWork($: Engine, at: At, text: string): Promise<void> {
  const { order, cook } = (await seat($, at)) ?? {}
  if (!order || !cook) return
  if (order.stage !== 'cooking') throw new Error('This order is closed. Open it again first.')
  if (isHeatOff(order)) throw new Error('The heat is off. Turn it up first.')
  const words = plain(text).trim()
  if (cook.status === 'cooking' && cook.agentId) {
    const { isDelivered } = await $.session.send({ to: { agentId: cook.agentId }, text: words })
    if (!isDelivered) throw new Error(`${cook.name} did not hear that. Stop it, and then send it back to work.`)
    return tell($, `${cook.name} hears that at its next step.`)
  }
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
  const found = await cookOf($, agentId)
  if (found?.cook.asks !== undefined) await editCook($, found.at, cook => omit(cook, 'asks'))
}

/** A cook's turn is over. */
export async function turnOver($: Engine, { agentId, answer, reason }: { agentId: string; answer: string; reason: string }): Promise<void> {
  const found = await cookOf($, agentId)
  if (!found) return
  const { at, cook } = found
  const wasBraked = braked.delete(agentId)
  const now = await $.clock.now()
  await readBills($)
  await editCook($, at, one => {
    const status = one.status !== 'cooking' ? one.status : reason === 'answer' ? 'plated' : reason === 'aborted' ? 'stopped' : 'failed'
    const said = wasBraked ? undefined : clip(plain(answer).trim(), 3000)
    return {
      ...omit(one, 'doing', 'asks'),
      status,
      endedAt: now,
      ...(said ? { said } : {}),
      ...(status === 'failed' ? { note: reason === 'refusal' ? 'The model refused to go on with this.' : 'The model could not be reached.' } : {}),
    }
  })
  await fillStoves($)
  if (cook.status === 'fired') return
  // What it made is looked at whatever the reason, so a cook that was cut off still has something to show.
  later($, async () => {
    try {
      const { tree } = await saveCopy($, at)
      const plate = (await readPlates($))[at.id]
      if (!plate || plate.tree !== tree || plate.isBad) await takePlate($, at)
      const now = (await seat($, at))?.cook
      if (now?.status === 'plated' && settling.has(keyOf(at))) {
        if (now.mustFix.length) await tell($, `${cook.name} left git's conflict markers in ${now.mustFix.join(', ')}. Send it back to settle them.`, true)
        else if (settling.delete(keyOf(at))) await tell($, `${cook.name} settled it. Look at the result, and keep it if you still like it.`)
      }
    } finally {
      await callOut($, at)
    }
  })
}

/** Tells the person who is done, once the picture is there. */
async function callOut($: Engine, at: At): Promise<void> {
  const found = await seat($, at)
  if (!found) return
  const { order, cook } = found
  const isLast = !order.cooks.some(one => isOut(one) || (one.status === 'waiting' && !one.note))
  if (isLast) await $.ui.notify(`Megacook: ${order.title}. ${count(order.cooks.filter(one => one.status === 'plated').length, 'plate is', 'plates are')} on the wall.`)
  else if (cook.status === 'plated' && !(await isPanelOpen($))) $.ui.toast(`${cook.name} plated: ${cook.dish}`)
}

/**
 * Looked at before every request a cook makes. A reason to stop here means no
 * request goes out, so nothing more is spent.
 */
export async function brake($: Engine, agentId: string): Promise<string | undefined> {
  await readBills($)
  const found = await cookOf($, agentId)
  if (!found) return undefined
  const { order, cook, at } = found
  const stopped = (why: string) => {
    braked.add(agentId)
    return `[Megacook stopped this cook: ${why}. Nothing was done in this turn.]`
  }
  if (order.stage !== 'cooking') return stopped('the order is closed')
  if (cook.status === 'fired' || cook.status === 'stopped') return stopped('the person stopped it')
  if (isHeatOff(order)) {
    await editCook($, at, one => ({ ...one, status: 'cold', note: `The order reached its cap of ${money(order.cap)}.` }))
    return stopped(`the heat cap of ${money(order.cap)} was reached`)
  }
  // Someone else woke it, such as Claude with a message of its own.
  if (cook.status === 'plated' || cook.status === 'kept') {
    await editCook($, at, one => ({ ...omit(one, 'endedAt', 'note'), status: 'cooking' }))
    watch($)
  }
  return undefined
}

const EDITS: Record<string, string> = { Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path' }
const SHARED_GIT = /\bgit(?:\s+-[cC]\s+\S+|\s+-\S+)*\s+(push|pull|fetch|stash|worktree|update-ref|branch|tag|config|remote|gc|prune|submodule)\b/

/** Why a cook may not do this, or nothing. It keeps honest cooks on their own ground; it is no sandbox. */
export async function guard($: Engine, e: { agentId: string; tool: string; [key: string]: unknown }): Promise<string | undefined> {
  const found = await cookOf($, e.agentId)
  if (!found?.cook.path || !found.order.repo) return undefined
  const { order, cook, at } = found
  const { root } = order.repo!
  const path = cook.path!
  const field = EDITS[e.tool]
  if (field) {
    const file = resolve(folderOf({ order, cook }), String(e[field] ?? ''))
    if (!file.startsWith(`${path}/`)) return `That is outside your copy. Yours is ${path}. The other files belong to the person or to another cook.`
    // What a cook writes is its own, also when a command of the ticket had left the file.
    const own = file.slice(path.length + 1)
    written.get(keyOf(at))?.add(own)
    const mess = await readMess($, at, path)
    if (mess[own]) await writeMess($, at, path, omit(mess, own))
  }
  if (e.tool === 'Bash') {
    const command = String(e.command ?? '')
    if (Object.values(commandsFor(order, cook)).includes(command)) return undefined
    const [, verb] = SHARED_GIT.exec(command) ?? []
    if (verb) return `git ${verb} reaches past your copy into the person's repository. Megacook saves your work by itself.`
    if (/(?:^|[\s;&|(])gh\s/.test(command)) return 'Cooks do not touch GitHub.'
    if (command.replaceAll(path, '').includes(root)) return `That is the person's own project. Your copy of it is ${path}.`
  }
  return undefined
}

function resolve(folder: string, path: string): string {
  const parts: string[] = []
  for (const part of (path.startsWith('/') ? path : `${folder}/${path}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** What cooks put behind a check to see how it ended, such as `&& echo PASS` or `; echo "exit: $?"`. */
const SAYS_SO = /^ *(?:&&|;) *echo (["']?)[\w .:=-]*(?:\$\?)?\1 *$/

/** Whether the person said yes to this very command when they read the ticket. A word on how it ended may follow it. */
export async function isAgreed($: Engine, agentId: string, command: unknown): Promise<boolean> {
  const found = await cookOf($, agentId)
  if (!found || (await readAgreed($)) !== found.order.id) return false
  const words = String(command)
  return Object.values(commandsFor(found.order, found.cook)).some(agreed => agreed !== undefined && (words === agreed || (words.startsWith(agreed) && SAYS_SO.test(words.slice(agreed.length)))))
}

// ------------------------------------------------------------------- the clock

/** Reads what each cook costs, and what it is at. */
async function readBills($: Engine): Promise<void> {
  const agents = new Map((await $.agent.list()).map(agent => [agent.id, agent]))
  await editOrder($, order => {
    if (!order) return order
    let isNews = false
    const cooks = order.cooks.map(cook => {
      const agent = cook.agentId ? agents.get(cook.agentId) : undefined
      if (!agent) return cook
      const usd = Math.max(agent.cost?.usd ?? 0, cook.bills[agent.id] ?? 0)
      // The engine sums up what an agent does every half a minute or so. A new sum is worth more than the last step.
      const isSummed = cook.status === 'cooking' && agent.label !== agent.description && agent.label !== labels.get(agent.id)
      if (isSummed) labels.set(agent.id, agent.label)
      if (usd === cook.bills[agent.id] && !isSummed) return cook
      isNews = true
      return { ...cook, bills: { ...cook.bills, [agent.id]: usd }, ...(isSummed ? { doing: oneLine(agent.label) } : {}) }
    })
    return isNews ? { ...order, cooks } : order
  })
}

/** Keeps the wall current while a cook is out. */
export function watch($: Engine): void {
  if (isPolling) return
  isPolling = true
  const look = async (): Promise<void> => {
    const isShown = await isPanelOpen($)
    if (isShown !== (await readIsOpen($))) await editIsOpen($, () => isShown)
    const at = await $.clock.now()
    await editNow($, () => at)
    await readBills($)
    await findMissing($)
    const order = await readOrder($)
    if (order?.stage === 'cooking' && order.cooks.some(isOut)) later($, look, POLL_MS)
    else isPolling = false
  }
  later($, () => look().catch(error => ((isPolling = false), Promise.reject(error))))
}

/** A cook whose agent is over, and whose last word never came, is not cooking. */
async function findMissing($: Engine): Promise<void> {
  const order = await readOrder($)
  const agents = await $.agent.list()
  for (const { id, agentId, status } of order?.cooks ?? []) {
    if (status !== 'cooking' || !agentId) continue
    const agent = agents.find(one => one.id === agentId)
    if (agent && ['pending', 'running', 'paused'].includes(agent.taskStatus)) {
      missed.delete(agentId)
      continue
    }
    const times = (missed.get(agentId) ?? 0) + 1
    missed.set(agentId, times)
    if (times < MOST_MISSED) continue
    missed.delete(agentId)
    await editCook($, { orderId: order!.id, id }, cook => (cook.status === 'cooking' ? { ...cook, status: 'stopped', note: 'Its agent went away.' } : cook))
    await fillStoves($)
  }
}

// ------------------------------------------------------------------- keeping it

/** Lands a cook's work in the project. */
export function keepIt($: Engine, at: At, how: { isForced?: boolean } = {}): Promise<void> {
  return onPass(() => keep($, at, how))
}

async function keep($: Engine, at: At, { isForced = false }: { isForced?: boolean }): Promise<void> {
  const { order, cook: before } = await need($, at)
  if (isOut(before)) throw new Error(`${before.name} is still at it. Stop it first, or wait until it has plated.`)
  if (before.status === 'fired') throw new Error(`${before.name} is fired. Rehire it first.`)
  const other = rivalOf(order, before)
  if (other) throw new Error(`${other.name}'s version is in your project. Take that one back first, then keep this one.`)

  const note = await bringUp($, at)
  if (note) {
    const files = (await need($, at)).cook.mustFix.join(', ')
    await backToWork($, at, note)
    settling.add(keyOf(at))
    throw new Error(`${before.name}'s work and the project disagree about ${files}. ${before.name} is settling that in its copy. Nothing in your project has changed.`)
  }
  const work = await saveCopy($, at)
  const { cook } = await need($, at)
  if (cook.mustFix.length) throw new Error(`These still have git's conflict markers in them: ${cook.mustFix.join(', ')}. Send ${cook.name} back to settle them.`)
  if (!cook.changed.length) throw new Error(`${cook.name} has changed nothing that is not in your project already.`)

  // A person may overrule a taste test they have read the end of, and only for the work it was about.
  const { taste } = commandsFor(order, cook)
  if (taste && !(isForced && cook.tasted?.tree === work.tree)) {
    await prepare($, at)
    const ran = await onStove(() => runInCopy($, at, taste, { timeoutMs: TASTE_MS }))
    if (ran.exitCode !== 0) {
      await editCook($, at, one => ({ ...one, tasted: { tree: work.tree, text: outputOf(ran, 20) } }))
      throw new Error(`${cook.name}'s work failed the taste test, so it was not kept. Nothing in your project has changed.`)
    }
  }
  const landed = { from: cook.base.commit, to: work.commit }
  await inGit(() => land(runner($), order.repo!, landed))
  await editCook($, at, one => ({ ...omit(one, 'note', 'tasted'), status: 'kept', landed: [...(one.landed ?? []), landed] }))
  await refreshSave($)
  if (order.kind === 'takes') {
    // The choice is made, so the others need not go on.
    for (const one of (await readOrder($))?.cooks ?? []) {
      if (one.id !== at.id && (isOut(one) || one.status === 'waiting')) await stopCook($, { orderId: at.orderId, id: one.id }, 'stopped', `${cook.name}'s version was kept.`)
    }
  }
  await tell($, `It cooked. ${count(cook.changed.length, 'file')} of ${cook.name}'s ${cook.changed.length === 1 ? 'is' : 'are'} in your project, not committed yet.`)
}

/** Takes what a cook landed last out of the project again, or all it ever landed. */
export function takeBack($: Engine, at: At, { isAll = false }: { isAll?: boolean } = {}): Promise<void> {
  return onPass(async () => {
    const { order, cook } = await need($, at)
    if (!isIn(cook)) throw new Error(`Nothing of ${cook.name}'s is in your project.`)
    if (cook.status === 'prepping') throw new Error(`${cook.name} is just getting ready. Try again in a moment.`)
    for (const landed of cook.landed!.slice(isAll ? 0 : -1).reverse()) {
      await inGit(async () => {
        await land(runner($), order.repo!, { ...landed, isBack: true })
        await rebase($, at, landed)
      })
      await editCook($, at, one => {
        const left = (one.landed ?? []).slice(0, -1)
        return { ...one, landed: left, ...(one.status === 'kept' && !left.length ? { status: 'plated' as const } : {}) }
      })
    }
    await refreshSave($)
    await tell($, `${cook.name}'s work is out of your project again. Its copy still has it.`)
  })
}

/** A copy that has caught up since its work landed builds on that work, which is gone from the project now. */
async function rebase($: Engine, at: At, landed: { from: string; to: string }): Promise<void> {
  const { order, cook } = await need($, at)
  if (cook.base.commit === landed.from || !order.repo || !order.save) return
  const run = runner($)
  const base = await without(run, await placeOf(run, order.repo.root, order.id), { ...landed, base: cook.base, after: order.save, ref: `refs/megacook/${order.id}/save` })
  if (!base) return
  await editOrder($, now => (now?.id === order.id ? { ...now, save: base } : now))
  await editCook($, at, one => ({ ...one, base }))
}

// ------------------------------------------------------------- one cook, by name

/** A thing to do that names one cook, such as `keep miso` or `tell miso less blue`. Any other words are an order. */
export async function readTending($: Engine, words: string): Promise<{ label: string; job: () => Promise<unknown> } | undefined> {
  const [, verb = '', name = '', rest = ''] = /^(keep|undo|tell|stop|fire|rehire)\s+(\S+?)[:,.]?(?:\s+([\s\S]+))?$/i.exec(words) ?? []
  const order = await readOrder($)
  const cook = order?.cooks.find(({ id }) => id === name.toLowerCase())
  if (!order || !cook || order.stage === 'ticket') return undefined
  const at = { orderId: order.id, id: cook.id }
  switch (`${verb.toLowerCase()}${verb.toLowerCase() === 'tell' ? '' : ` ${rest.toLowerCase()}`}`.trim()) {
    case 'keep': return { label: `Trying ${cook.name}'s version, then putting it in your project`, job: () => keepIt($, at) }
    case 'keep anyway': return { label: `Putting ${cook.name}'s version in your project`, job: () => keepIt($, at, { isForced: true }) }
    case 'undo': return { label: `Taking ${cook.name}'s work out of your project`, job: () => takeBack($, at) }
    case 'stop': return { label: `Stopping ${cook.name}`, job: () => stopCook($, at, 'stopped') }
    case 'fire': return { label: `Letting ${cook.name} go`, job: () => stopCook($, at, 'fired') }
    case 'rehire':
      if (cook.status !== 'fired') throw new Error(`${cook.name} is not fired.`)
      return { label: `Getting ${cook.name} back`, job: () => backToWork($, at, REHIRED) }
    case 'tell':
      if (!rest) throw new Error(`Say what: /megacook tell ${cook.name} <what to change>`)
      return { label: `Telling ${cook.name}`, job: () => backToWork($, at, rest) }
  }
  return undefined
}

// ----------------------------------------------------------- closing and cleaning

export async function closeOrder($: Engine): Promise<void> {
  await stopAll($)
  await editOrder($, order => order && { ...order, stage: 'done' })
  await loadLeftovers($)
}

/** Opens a closed order again. Nobody starts by it. */
export async function reopen($: Engine): Promise<void> {
  await editOrder($, order => (order?.stage === 'done' ? { ...order, stage: 'cooking' } : order))
}

export async function tearUp($: Engine): Promise<void> {
  await editOrder($, order => (order?.stage === 'ticket' ? null : order))
}

/** What `/megacook close` does, and what it says. */
export async function shutKitchen($: Engine): Promise<string> {
  const order = await readOrder($)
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
  await loadLeftovers($)
  await tell($, `${count(copies, 'copy', 'copies')} and the save points of that order are gone. What you kept is still in your project.`)
}

// ----------------------------------------------------------- coming and going

/** Looks at what is there when a session starts, or another conversation takes over in this window. */
export async function settleIn($: Engine, { isNew = true } = {}): Promise<void> {
  const order = await readOrder($)
  if (!order) return
  if (order.stage === 'ticket') return
  const running = new Set((await $.agent.list()).filter(agent => ['pending', 'running'].includes(agent.taskStatus)).map(({ id }) => id))
  const isAnother = isNew && (await readAgreed($)) !== order.id
  await editOrder($, now => now && {
    ...now,
    cooks: now.cooks.map(cook => {
      const isGone = (isOut(cook) || cook.status === 'waiting') && !(cook.agentId && running.has(cook.agentId))
      const one: Cook = isGone ? { ...omit(cook, 'asks'), status: 'stopped', note: 'It stopped when the session closed. Its copy is as it left it.' } : cook
      // The engine counts from zero again in a new process, so what was spent before is kept apart.
      return isAnother ? { ...one, bills: { before: Object.values(one.bills).reduce((sum, usd) => sum + usd, 0) } } : one
    }),
  })
  watch($)
}

/** Another conversation takes over in this window, so nobody will look at these cooks. */
export async function leave($: Engine): Promise<void> {
  const order = await readOrder($)
  await editAgreed($, () => null)
  for (const { agentId, status } of order?.cooks ?? []) if (agentId && status === 'cooking') await cut($, agentId)
}
