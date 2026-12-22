/**
 * Keeps missions current. One Claude Code window looks after each mission: it
 * reads the mission's events, answers what it may, and saves the mission to the
 * store. The other windows of the project draw what it saved, and one of them
 * takes over when it goes quiet.
 */


import { answerPrompt, asText, checkPath, MOST_FILE_BYTES } from '../lib/home.ts'
import { homeOf } from '../lib/launch.ts'
import { applyAll, applySession, clip, isOver, newMission, readFrom, settle, unsettle, type Ask, type Mission } from '../lib/mission.ts'
import { pickCodename, slug } from '../lib/dossier.ts'
import { ApiError, explain, fromBase64, text, type OutgoingEvent, type Session } from '../lib/wire.ts'
import { cloud, settings, SignInNeeded, training, type Engine } from './cloud.ts'
import { editBusy, editIsOpen, editMissions, editNotice, editNow, editReplies, readIsOpen, readMissions, readPage, readReplies } from './state.ts'

export const PANE = 'spymaster'

const TICK_MS = 1000
const CLAIM_MS = 30_000
const HEARTBEAT_MS = 8_000
const SAVE_MS = 2_000
const MOST_MISSIONS = 20
const PREVIEW = 600

type Kept = { mission: Mission; by: string; at: number }
type Hold = { version: number; savedAt: number; isDirty: boolean; isSaving: boolean }

const keyOf = (id: string) => `mission:${id}`

// This window's own notes. They start over when the mod reloads, and the store
// has what matters.
const mine = new Map<string, Hold>()
const polling = new Set<string>()
const dueAt = new Map<string, number>()
const lost = new Map<string, number>()
const raised = new Set<string>()
let self = ''
let root = ''
let home = ''
let isMinding = false
let isTicking = false
let syncedAt = 0
let shownStatus: string | undefined

export const where = () => ({ root, home })

// ---------------------------------------------------------------- small tools

/** Starts work after the current event is over, so a press or a command answers at once. */
export function later($: Engine, job: () => Promise<unknown>, ms = 1): void {
  $.clock.after(ms, () => {
    void job().catch(error => tell($, explain(error), true))
  })
}

export async function tell($: Engine, message: string, isBad = false): Promise<void> {
  await editNotice($, () => ({ text: message, isBad }))
}

export async function hush($: Engine): Promise<void> {
  await editNotice($, () => null)
}

/** Runs one piece of work with its name on show, and says what went wrong. */
export function start($: Engine, label: string, job: () => Promise<unknown>): void {
  later($, async () => {
    await editBusy($, () => label)
    await hush($)
    try {
      await job()
    } catch (error) {
      await tell($, explain(error), true)
    } finally {
      await editBusy($, () => null)
    }
  })
}

export async function find($: Engine, id: string): Promise<Mission | undefined> {
  return (await readMissions($)).find(mission => mission.id === id)
}

export async function change($: Engine, id: string, edit: (mission: Mission) => Mission): Promise<Mission | undefined> {
  let after: Mission | undefined
  await editMissions($, list => list.map(mission => (mission.id === id ? (after = edit(mission)) : mission)))
  const hold = mine.get(id)
  if (hold) hold.isDirty = true
  return after
}

export async function isPanelOpen($: Engine): Promise<boolean> {
  return (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
}

const byNewest = (list: Mission[]) => [...list].sort((one, other) => other.startedAt - one.startedAt)

// ---------------------------------------------------------- who looks after it

/** Puts a mission on this window's desk and in the store. */
export async function add($: Engine, mission: Mission): Promise<void> {
  await editMissions($, list => byNewest([mission, ...list.filter(other => other.id !== mission.id)]))
  if (mission.isTraining) return
  const at = await $.clock.now()
  const held = await $.store.get(keyOf(mission.id), { isVersioned: true })
  const { isSet, version } = await $.store.set(keyOf(mission.id), { mission, by: self, at }, { ifVersion: held.version })
  if (isSet) mine.set(mission.id, { version, savedAt: at, isDirty: false, isSaving: false })
  await tidy($)
}

/** Takes a mission over: when nobody looks after it, or when the person acts on it here. */
export async function claim($: Engine, id: string, isForced = false): Promise<boolean> {
  if (mine.has(id)) return true
  const held = await $.store.get(keyOf(id), { isVersioned: true })
  const kept = held.value as Kept | undefined
  // A training mission lives in this window alone.
  if (!kept) return (await find($, id))?.isTraining === true
  const at = await $.clock.now()
  if (kept.by !== self && !isForced && at - kept.at < CLAIM_MS) return false
  const { isSet, version } = await $.store.set(keyOf(id), { ...kept, by: self, at }, { ifVersion: held.version })
  if (!isSet) return false
  mine.set(id, { version, savedAt: at, isDirty: false, isSaving: false })
  await editMissions($, list => byNewest([kept.mission, ...list.filter(other => other.id !== id)]))
  return true
}

async function save($: Engine, id: string): Promise<void> {
  const hold = mine.get(id)
  const mission = await find($, id)
  if (!hold || hold.isSaving || !mission) return
  hold.isSaving = true
  hold.isDirty = false
  try {
    const at = await $.clock.now()
    const { isSet, version } = await $.store.set(keyOf(id), { mission, by: self, at }, { ifVersion: hold.version })
    if (isSet) Object.assign(hold, { version, savedAt: at })
    // Another window took it over.
    else mine.delete(id)
  } finally {
    hold.isSaving = false
  }
}

/** Reads what the project's other windows saved, and picks up what nobody looks after. */
async function sync($: Engine): Promise<void> {
  const kept: Kept[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith('mission:')) continue
    const one = (await $.store.get(key)) as Kept | undefined
    if (one?.mission.home === home) kept.push(one)
  }
  for (const { mission, by } of kept) if (by !== self) mine.delete(mission.id)

  const before = await readMissions($)
  const others = kept.filter(({ mission }) => !mine.has(mission.id)).map(({ mission }) => mission)
  const after = byNewest([...before.filter(mission => mine.has(mission.id) || mission.isTraining), ...others])
  if (JSON.stringify(after) !== JSON.stringify(before)) await editMissions($, () => after)
  if (isMinding) for (const { mission } of kept) if (!isOver(mission)) await claim($, mission.id)
}

/** Drops the oldest finished missions once there are too many to keep. */
async function tidy($: Engine): Promise<void> {
  const list = await readMissions($)
  const over = list.filter(mission => isOver(mission) && !mission.isTraining)
  for (const mission of over.slice(Math.max(0, MOST_MISSIONS - (list.length - over.length)))) await forget($, mission.id)
}

export async function forget($: Engine, id: string): Promise<void> {
  mine.delete(id)
  await $.store.delete(keyOf(id))
  await editMissions($, list => list.filter(mission => mission.id !== id))
}

// ------------------------------------------------------------------ the clock

/** Starts keeping missions current for this session. */
export async function open($: Engine, isInteractive: boolean): Promise<void> {
  self = await $.session.id()
  root = await $.session.root()
  home = homeOf(root)
  isMinding = isInteractive
  // The pretend cloud is new, so its old missions have nowhere to come back from.
  await editMissions($, list => list.filter(mission => !mission.isTraining || training.sessions.has(mission.id)))
  await editBusy($, () => null)
  $.ui.status(undefined)
  await sync($)
  if (isMinding) $.clock.every(TICK_MS, () => void tick($))
}

/** Lets another window pick up at once what this one was looking after. */
export async function close($: Engine): Promise<void> {
  isMinding = false
  for (const [id, hold] of mine) {
    const mission = await find($, id)
    if (mission && !isOver(mission)) await $.store.set(keyOf(id), { mission, by: self, at: 0 }, { ifVersion: hold.version })
  }
  mine.clear()
}

async function tick($: Engine): Promise<void> {
  if (isTicking || !isMinding) return
  isTicking = true
  try {
    const at = await $.clock.now()
    const list = await readMissions($)
    const isBusy = list.some(mission => !isOver(mission))
    const isOpen = list.length > 0 && (await isPanelOpen($))
    if (isOpen !== (await readIsOpen($))) await editIsOpen($, () => isOpen)
    if (at - syncedAt >= (isBusy || isOpen ? 5_000 : CLAIM_MS)) {
      syncedAt = at
      await sync($)
    }
    const view = await readPage($)
    for (const mission of list) {
      if (!mine.has(mission.id) && !mission.isTraining) continue
      const pace = paceOf(mission, isOpen, isOpen && view.at === 'mission' && view.id === mission.id)
      if (pace === undefined || at < (dueAt.get(mission.id) ?? 0)) continue
      dueAt.set(mission.id, at + pace * 2 ** Math.min(4, lost.get(mission.id) ?? 0))
      void poll($, mission.id)
    }
    for (const [id, hold] of mine) {
      const isAlive = list.some(mission => mission.id === id && !isOver(mission))
      if ((hold.isDirty && at - hold.savedAt >= SAVE_MS) || (isAlive && at - hold.savedAt >= HEARTBEAT_MS)) void save($, id)
    }
    if (isBusy && isOpen) await editNow($, () => at)
    showStatus($, list)
  } catch {
    // The next tick tries again.
  } finally {
    isTicking = false
  }
}

/** How long to wait before a mission's next read. A finished one is read only while someone looks at it. */
function paceOf(mission: Mission, isOpen: boolean, isShown: boolean): number | undefined {
  if (mission.isTraining) return isOver(mission) ? undefined : 900
  if (isOver(mission)) return isShown ? 15_000 : undefined
  if (mission.status === 'needs-you') return 5_000
  return isOpen ? 1_800 : 4_000
}

function showStatus($: Engine, list: Mission[]): void {
  const out = list.filter(mission => !isOver(mission))
  const waiting = out.filter(needsPerson).length
  const line = out.length
    ? `${out.length} ${out.length === 1 ? 'agent' : 'agents'} out${waiting ? `, ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : ''}`
    : undefined
  if (line === shownStatus) return
  shownStatus = line
  $.ui.status(line)
}

export const needsPerson = (mission: Mission): boolean => mission.asks.length > 0

// ------------------------------------------------------------ reading a mission

export async function poll($: Engine, id: string): Promise<void> {
  if (polling.has(id)) return
  polling.add(id)
  try {
    const before = await find($, id)
    if (!before) return
    const api = await cloud($, before.isTraining)
    const events = await api.events(id, readFrom(before))
    const at = await $.clock.now()
    lost.delete(id)
    let after: Mission | undefined = before
    if (applyAll(before, events, at) !== before) after = await change($, id, mission => applyAll(mission, events, at))
    if (!after) return
    for (const ask of after.asks) meet($, after, ask)
    if (isOver(after) && !isOver(before)) await wrapUp($, id)
  } catch (error) {
    await stumble($, id, error)
  } finally {
    polling.delete(id)
  }
}

async function stumble($: Engine, id: string, error: unknown): Promise<void> {
  const mission = await find($, id)
  if (!mission) return
  if (error instanceof ApiError && error.status === 404) {
    const at = await $.clock.now()
    await change($, id, one => ({ ...one, status: 'failed', asks: [], endedAt: at, reason: 'It is no longer on the account.' }))
    return
  }
  const tries = (lost.get(id) ?? 0) + 1
  lost.set(id, tries)
  if (tries === 3 || (tries === 1 && error instanceof SignInNeeded)) {
    await tell($, `Lost touch with ${mission.codename}. ${explain(error)}${error instanceof SignInNeeded ? '' : ' Still trying.'}`, true)
  }
}

/** Reads the final totals and what it left, then says it is back. */
async function wrapUp($: Engine, id: string, tries = 3): Promise<void> {
  const mission = await find($, id)
  if (!mission || !isOver(mission)) return
  const api = await cloud($, mission.isTraining)
  const [session, files] = await Promise.all([api.session(id), api.outputs(id)])
  const after = await change($, id, one => ({ ...applySession(one, session), files }))
  // A file can take a few seconds to be listed after the agent stops.
  if (!files.length && mission.status === 'done' && tries > 1) later($, () => wrapUp($, id, tries - 1), 3_000)
  if (tries === 3 && after && after.status !== 'stopped') {
    const view = await readPage($)
    if (view.at === 'mission' && view.id === id && (await isPanelOpen($))) await change($, id, one => ({ ...one, isRead: true }))
    await alert($, after, after.status === 'done' ? 'It is back.' : (after.reason ?? 'It ended.'))
  }
}

async function alert($: Engine, mission: Mission, message: string): Promise<void> {
  const line = clip(message.replace(/\s+/g, ' '), 160)
  $.ui.notify(line, { title: `${mission.codename}: ${mission.title}` })
  if (!(await isPanelOpen($))) $.ui.toast(`${mission.codename}: ${line}`, { timeoutMs: 8_000 })
}

/** Follows a session someone else started, or one just sent. */
export async function follow($: Engine, session: Session, about: { codename?: string; agentName?: string; isTraining?: boolean } = {}): Promise<Mission> {
  const known = await find($, session.id)
  if (known) return known
  const taken = (await readMissions($)).map(mission => mission.codename)
  const mission = newMission(session, {
    codename: about.codename ?? session.metadata['spymaster_codename'] ?? pickCodename(Math.random, taken),
    ...(about.agentName ? { agentName: about.agentName } : {}),
    ...(about.isTraining ? { isTraining: true } : {}),
    home,
    now: await $.clock.now(),
  })
  // A folder and a name on screen both come from the codename, so two may not share it.
  if (taken.some(name => slug(name) === slug(mission.codename))) mission.codename = pickCodename(Math.random, taken)
  await add($, mission)
  later($, () => poll($, mission.id))
  return mission
}

// -------------------------------------------------------- what an agent asks for

/** Deals with a new ask: answers what needs nobody, and calls the person for the rest. */
function meet($: Engine, mission: Mission, ask: Ask): void {
  if (raised.has(ask.id)) return
  raised.add(ask.id)
  later($, async () => {
    switch (ask.kind) {
      case 'question-for-session':
        return draftAnswer($, mission.id, ask)
      case 'file':
        return offerFile($, mission.id, ask)
      case 'approve':
        return alert($, mission, `Wants to run ${ask.tool}: ${ask.detail}`)
      case 'question-for-you':
        return alert($, mission, ask.question)
      case 'foreign':
        return
    }
  })
}

async function keepReply($: Engine, askId: string, reply: { text: string; problem?: string }): Promise<void> {
  await editReplies($, known => ({ ...Object.fromEntries(Object.entries(known).slice(-30)), [askId]: reply }))
}

/** Has this session's own model answer, with the whole conversation to go on. */
export async function draftAnswer($: Engine, id: string, ask: Extract<Ask, { kind: 'question-for-session' }>): Promise<void> {
  const mission = await find($, id)
  if (!mission || (await readReplies($))[ask.id]?.text) return
  const reply = await $.model.fork({ prompt: answerPrompt(mission.codename, mission.title, ask.question) })
  if (!reply.isAnswered) {
    const problem =
      reply.reason === 'nothing-to-fork'
        ? 'This session has no conversation to answer from yet, so this one is for you.'
        : 'Claude could not write an answer, so this one is for you.'
    await keepReply($, ask.id, { text: '', problem })
    return alert($, mission, ask.question)
  }
  const answer = await $.session.redact(reply.text.trim())
  const current = await find($, id)
  if (!current?.asks.some(one => one.id === ask.id)) return
  if (settings.answersFreely || current.trust.answers) return sendResult($, id, ask, answer)
  await keepReply($, ask.id, { text: answer })
  await alert($, mission, `Asks: ${ask.question}`)
}

/** Refuses what may never leave, and shows the person the rest. */
async function offerFile($: Engine, id: string, ask: Extract<Ask, { kind: 'file' }>): Promise<void> {
  const mission = await find($, id)
  if (!mission) return
  const found = await readHomeFile($, ask.path)
  if ('refusal' in found) return sendResult($, id, ask, found.refusal, true)
  if (mission.trust.files && !found.isIgnored) return sendResult($, id, ask, found.text)
  await keepReply($, ask.id, {
    text: clip(found.text, PREVIEW),
    ...(found.isIgnored ? { problem: 'Git ignores this file, so check that nothing in it is private.' } : {}),
  })
  await alert($, mission, `Wants to read ${ask.path}`)
}

type HomeFile = { text: string; isIgnored: boolean } | { refusal: string }

export async function readHomeFile($: Engine, path: string): Promise<HomeFile> {
  const checked = checkPath(path)
  if ('refusal' in checked) return checked
  const full = `${root}/${checked.path}`
  if (!(await $.fs.exists(full))) return { refusal: 'There is no such file in the project.' }
  // A link inside the project may point anywhere, so the rules apply to where it ends.
  const [top, file] = await Promise.all([$.fs.stat(root, { resolve: true }), $.fs.stat(full, { resolve: true })])
  const inside = `${(top.realPath ?? root).replace(/[\\/]+$/, '')}/`
  const real = (file.realPath ?? full).replace(/\\/g, '/')
  if (!real.startsWith(inside.replace(/\\/g, '/'))) return { refusal: 'That path leads outside the project folder.' }
  const again = checkPath(real.slice(inside.length))
  if ('refusal' in again) return again
  if (file.kind !== 'file') return { refusal: 'That is not a file.' }
  if (file.size > MOST_FILE_BYTES) return { refusal: `That file is ${Math.round(file.size / 1024)} KB, and at most ${MOST_FILE_BYTES / 1000} KB can be sent.` }
  const contents = asText(fromBase64((await $.fs.read(full, { as: 'bytes' })).base64))
  if (contents === undefined) return { refusal: 'That file is not text.' }
  const ignored = await $.process.run(['git', '-C', root, 'check-ignore', '--quiet', '--', checked.path]).catch(() => undefined)
  return { text: await $.session.redact(contents), isIgnored: ignored?.exitCode === 0 }
}

// ------------------------------------------------------------- sending an answer

export async function sendResult($: Engine, id: string, ask: Ask, answer: string, isError = false): Promise<void> {
  await respond($, id, ask, {
    type: 'user.custom_tool_result',
    custom_tool_use_id: ask.id,
    content: text(answer || '(empty)'),
    ...(isError ? { is_error: true } : {}),
  })
}

/** Answers one ask. It leaves the panel at once, and comes back if the answer did not get through. */
export async function respond($: Engine, id: string, ask: Ask, event: OutgoingEvent): Promise<void> {
  if (!(await claim($, id, true))) throw new Error('Another window just took this mission. Try again.')
  const mission = await change($, id, one => settle(one, ask.id))
  const api = await cloud($, mission?.isTraining)
  try {
    await api.send(id, [event])
  } catch (error) {
    if (error instanceof ApiError && error.status === 400 && (await isAnswered($, id, ask))) return
    await change($, id, one => unsettle(one, ask))
    throw error
  }
  await poll($, id)
}

/** Whether someone answered first, such as the person in the Console. */
async function isAnswered($: Engine, id: string, ask: Ask): Promise<boolean> {
  const api = await cloud($, (await find($, id))?.isTraining)
  const events = await api.events(id, new Date(ask.at).toISOString())
  return events.some(event => event.type.startsWith('user.') && (event['tool_use_id'] === ask.id || event['custom_tool_use_id'] === ask.id))
}
