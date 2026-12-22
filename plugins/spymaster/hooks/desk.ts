/**
 * Keeps missions current. One Claude Code window looks after each mission: it
 * reads the mission's events, answers what it may, and saves the mission to the
 * store. The other windows of the project draw what it saved, and one of them
 * takes over when it goes quiet.
 */

import { answerPrompt, readHomeFile, type HomeFile } from '../lib/home.ts'
import { homeOf, ownerOf } from '../lib/launch.ts'
import { applyAll, applySession, clip, isOver, newMission, readFrom, say, settle, startOver, unsettle, type Ask, type Mission } from '../lib/mission.ts'
import { pickCodename, slug } from '../lib/dossier.ts'
import { ApiError, explain, text, type OutgoingEvent, type Session } from '../lib/wire.ts'
import { cloud, settings, SignInNeeded, thisComputer, training, type Engine } from './cloud.ts'
import { editBusy, editIsOpen, editMissions, editNotice, editNow, editReplies, readIsOpen, readMissions, readPage, readReplies } from './state.ts'

export const PANE = 'spymaster'

const TICK_MS = 1000
const CLAIM_MS = 30_000
const HEARTBEAT_MS = 8_000
const SAVE_MS = 2_000
/** How often the session's own totals are read while it works. Its events say nothing of cost until it rests. */
const TOTALS_MS = 30_000
/** Reads that may fail in a row before another window is let at the mission, and before one the account does not know counts as gone. */
const MOST_LOST = 3
const MOST_UNKNOWN = 6
const MOST_MISSIONS = 20
/** How long the store keeps a mission of a project that is no longer opened. */
const KEEP_MS = 60 * 86_400_000
const PREVIEW = 600

type Kept = { mission: Mission; by: string; at: number }
type Hold = { version: number; savedAt: number; isDirty: boolean; isSaving: boolean }

const keyOf = (id: string) => `mission:${id}`

// This window's own notes. They start over when the mod reloads, and the store
// has what matters.
const mine = new Map<string, Hold>()
const polling = new Set<string>()
const readAt = new Map<string, number>()
const lost = new Map<string, number>()
const totalledAt = new Map<string, number>()
const raised = new Set<string>()
/** The names of the work under way, the latest last. */
export const doing: string[] = []
let self = ''
let root = ''
let home = ''
let owner: string | undefined
let isMinding = false
let isTicking = false
let syncedAt = 0
let shownStatus: string | undefined

/** The project this window is in, and whose window it is. `settleIn` keeps it current. */
export const where = () => ({ root, home, owner: owner ?? '' })

/** Whether it still needs looking after: it is out, or what it left has not been looked up. */
const isOpenWork = (mission: Mission): boolean => !isOver(mission) || mission.files === undefined

/** Whether someone is at this window to show things to. */
export const isMinded = () => isMinding

// ---------------------------------------------------------------- small tools

/** Starts work after the current event is over, so a press or a command answers at once. */
export function later($: Engine, job: () => Promise<unknown>, ms = 1): void {
  $.clock.after(ms, () => {
    void job().catch(error => tell($, explain(error), true))
  })
}

/** Says something in the panel. What must not be missed is said beside it too, when it is shut. */
export async function tell($: Engine, message: string, isBad = false, isUrgent = isBad): Promise<void> {
  await editNotice($, () => ({ text: message, isBad }))
  if (isUrgent && !(await isPanelOpen($))) $.ui.toast(clip(message.replace(/\s+/g, ' '), 200), { timeoutMs: 8_000 })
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
      // Another piece of work may have started since, and not be over.
      doing.splice(doing.indexOf(label), 1)
      await editBusy($, () => doing.at(-1) ?? null)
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
  await settleIn($)
  const at = await $.clock.now()
  const kept: Kept[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith('mission:')) continue
    const one = (await $.store.get(key)) as Kept | undefined
    if (one?.mission.home === home) kept.push(one)
    else if (one && at - Math.max(one.at, one.mission.endedAt ?? one.mission.startedAt) > KEEP_MS) await $.store.delete(key)
  }
  for (const { mission, by } of kept) if (by !== self) mine.delete(mission.id)

  const before = await readMissions($)
  const others = kept.filter(({ mission }) => !mine.has(mission.id)).map(({ mission }) => mission)
  const after = byNewest([...before.filter(mission => mine.has(mission.id) || mission.isTraining), ...others])
  if (JSON.stringify(after) !== JSON.stringify(before)) await editMissions($, () => after)
  if (isMinding) for (const { mission } of kept) if (isOpenWork(mission)) await claim($, mission.id)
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

/** Notes which project this window is in. A `/cd` or a move into a worktree changes it. */
export async function settleIn($: Engine): Promise<void> {
  owner ??= await ownerOf(thisComputer($))
  root = await $.session.root()
  home = homeOf(root, owner)
}

/** Starts keeping missions current in this window. */
export async function open($: Engine, isInteractive: boolean): Promise<void> {
  // Two windows may hold one conversation, so its id alone does not name this window.
  self = `${await $.session.id()} ${await $.clock.now()}`
  isMinding = isInteractive
  // The pretend cloud is new, so its old missions have nowhere to come back from.
  await editMissions($, list => list.filter(mission => !mission.isTraining || training.sessions.has(mission.id)))
  doing.length = 0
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
    if (mission && isOpenWork(mission)) await $.store.set(keyOf(id), { mission, by: self, at: 0 }, { ifVersion: hold.version })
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
      if (pace === undefined || at - (readAt.get(mission.id) ?? 0) < pace * 2 ** Math.min(4, lost.get(mission.id) ?? 0)) continue
      readAt.set(mission.id, at)
      void poll($, mission.id)
    }
    for (const [id, hold] of mine) {
      // A window that cannot reach a mission lets go of it, for one that can.
      const isAlive = (lost.get(id) ?? 0) <= MOST_LOST && list.some(mission => mission.id === id && isOpenWork(mission))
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

/** How long to wait before a mission's next read. One that is over and looked up is read only while someone looks at it. */
function paceOf(mission: Mission, isOpen: boolean, isShown: boolean): number | undefined {
  if (mission.isTraining) return isOpenWork(mission) ? 900 : undefined
  if (isOver(mission)) return mission.files === undefined ? 4_000 : isShown ? 15_000 : undefined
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
    const events = await api.events(id, before.isGone ? undefined : readFrom(before))
    const at = await $.clock.now()
    lost.delete(id)
    const read = (mission: Mission) => applyAll(mission.isGone ? startOver(mission) : mission, events, at)
    let after: Mission | undefined = before
    if (read(before) !== before) after = await change($, id, read)
    if (!after) return
    for (const ask of after.asks) meet($, after, ask)
    if (isOver(after)) {
      if (after.files === undefined) await wrapUp($, id)
    } else if (at - (totalledAt.get(id) ?? 0) >= TOTALS_MS) {
      totalledAt.set(id, at)
      const session = await api.session(id)
      await change($, id, mission => applySession(mission, session))
    }
  } catch (error) {
    await stumble($, id, error)
  } finally {
    polling.delete(id)
  }
}

async function stumble($: Engine, id: string, error: unknown): Promise<void> {
  const mission = await find($, id)
  if (!mission || mission.isGone) return
  const tries = (lost.get(id) ?? 0) + 1
  lost.set(id, tries)
  const isUnknown = error instanceof ApiError && error.status === 404
  if (isUnknown && tries >= MOST_UNKNOWN && !mission.isGone) {
    const at = await $.clock.now()
    const reason = 'The account this window is signed in to does not have it. It was deleted, or another key sent it.'
    lost.delete(id)
    await change($, id, one => ({ ...one, status: 'failed', asks: [], files: one.files ?? [], endedAt: one.endedAt ?? at, isGone: true, reason }))
    return
  }
  if (tries === MOST_LOST || (tries === 1 && error instanceof SignInNeeded)) {
    const why = isUnknown ? 'The account this window is signed in to does not have it.' : explain(error)
    await tell($, `Lost touch with ${mission.codename}. ${why}${error instanceof SignInNeeded ? '' : ' Still trying.'}`, true)
  }
}

/** Reads the final totals and what it left, then says it is back. */
async function wrapUp($: Engine, id: string, tries = 3): Promise<void> {
  const mission = await find($, id)
  if (!mission || !isOver(mission)) return
  const api = await cloud($, mission.isTraining)
  const [session, files] = await Promise.all([api.session(id), api.outputs(id)])
  // Someone may have sent it on again in the meantime.
  const after = await change($, id, one => (isOver(one) ? { ...applySession(one, session), files } : one))
  if (!after || !isOver(after)) return
  // A file can take a few seconds to be listed after the agent stops.
  if (!files.length && mission.status === 'done' && tries > 1) later($, () => wrapUp($, id, tries - 1).catch(() => {}), 3_000)
  if (tries === 3 && after.status !== 'stopped') {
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
export async function follow(
  $: Engine,
  session: Session,
  about: { codename?: string; agentName?: string; isTraining?: boolean; root?: string } = {},
): Promise<Mission> {
  const known = await find($, session.id)
  if (known) return known
  const taken = (await readMissions($)).map(mission => mission.codename)
  const place = about.root ?? root
  // Anyone on the account can write a session's metadata, and a codename is shown and made into a folder.
  const given = /^[A-Z][a-z]{1,20} [A-Z][a-z]{1,20}( \d{1,3})?$/.exec(session.metadata['spymaster_codename'] ?? '')?.[0]
  const mission = newMission(session, {
    codename: about.codename ?? given ?? pickCodename(Math.random, taken),
    ...(about.agentName ? { agentName: about.agentName } : {}),
    ...(about.isTraining ? { isTraining: true } : {}),
    root: place,
    home: homeOf(place, owner),
    now: await $.clock.now(),
  })
  // A folder and a name on screen both come from the codename, so two may not share it.
  if (taken.some(name => slug(name) === slug(mission.codename))) mission.codename = pickCodename(Math.random, taken)
  await add($, mission)
  later($, () => poll($, mission.id))
  return mission
}

// -------------------------------------------------------- what an agent asks for

/**
 * Whether an ask is dealt with unprompted. The agent of a session that someone
 * else started gets nothing from this computer until the person says so.
 */
export const isMetAtOnce = ({ isOurs, trust }: Mission, ask: Ask): boolean =>
  ask.kind === 'question-for-session' ? isOurs === true || trust.answers : ask.kind === 'file' ? isOurs === true || trust.files : false

/** Deals with a new ask: answers what needs nobody, and calls the person for the rest. */
function meet($: Engine, mission: Mission, ask: Ask): void {
  // An approved tool of home's own comes back with the same id, as what it asks for.
  const key = `${ask.kind} ${ask.id}`
  if (raised.has(key)) return
  raised.add(key)
  later($, async () => {
    if (ask.kind === 'foreign') return
    if (!isMetAtOnce(mission, ask)) return alert($, mission, say(ask))
    try {
      if (ask.kind === 'question-for-session') await draftAnswer($, mission.id, ask)
      if (ask.kind === 'file') await offerFile($, mission.id, ask)
    } catch (error) {
      // It is the person's to answer now, with whatever there is so far.
      await fallBack($, ask.id, explain(error))
      await alert($, mission, say(ask))
    }
  })
}

/** Leaves an ask to the person, and says what went wrong with it. */
export async function fallBack($: Engine, askId: string, problem: string): Promise<void> {
  await keepReply($, askId, { text: (await readReplies($))[askId]?.text ?? '', problem })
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
  await keepReply($, ask.id, { text: answer })
  if (current.trust.answers || (settings.answersFreely && current.isOurs)) return sendResult($, id, ask, answer)
  await alert($, mission, `Asks: ${ask.question}`)
}

/** Refuses what may never leave, and shows the person the rest. */
export async function offerFile($: Engine, id: string, ask: Extract<Ask, { kind: 'file' }>): Promise<void> {
  const mission = await find($, id)
  if (!mission) return
  const found = await readFile($, mission, ask.path)
  if ('refusal' in found) return sendResult($, id, ask, found.refusal, true)
  if (mission.trust.files && !found.isIgnored) return sendResult($, id, ask, found.text)
  await keepReply($, ask.id, {
    text: clip(found.text, PREVIEW),
    ...(found.isIgnored ? { problem: 'Git ignores this file, so check that nothing in it is private.' } : {}),
  })
  await alert($, mission, `Wants to read ${ask.path}`)
}

/** The file as it would leave: under the project's rules, and without the secrets this session knows of. */
export async function readFile($: Engine, mission: Mission, path: string): Promise<HomeFile> {
  const found = await readHomeFile(thisComputer($), mission.root ?? root, path)
  return 'refusal' in found ? found : { ...found, text: await $.session.redact(found.text) }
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
