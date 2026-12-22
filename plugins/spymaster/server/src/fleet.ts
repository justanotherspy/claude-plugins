/**
 * The missions of this project, as the station server knows them. The account
 * is the record: every mission can be read again from its events, so nothing
 * here needs saving and a restarted server tells the same story.
 */

import { MARK, pickCodename } from '../../lib/dossier.ts'
import { collect } from '../../lib/haul.ts'
import { homeOf, launch, ON_PANEL } from '../../lib/launch.ts'
import { applyAll, applySession, clip, isOver, newMission, readFrom, resume, settle, stopWork, unsettle, type Ask, type Mission } from '../../lib/mission.ts'
import { topOf, type Computer } from '../../lib/pack.ts'
import { openTrainingCloud, TRAINING } from '../../lib/training.ts'
import { ApiError, connect, text, type Api, type OutgoingEvent, type Session, type Wire } from '../../lib/wire.ts'
import type { Dossier } from '../../types/index.d.ts'
import { overFetch, signIn, thisComputer, type Settings } from './node.ts'

/** Something that happened on a mission and is worth telling. The id is the cloud event's own. */
export type Moment = { id: string; at: number; mission: string; kind: 'needs_you' | 'finished'; what: string }

type Entry = {
  mission: Mission
  moments: Moment[]
  /** Whether the mod's panel puts its questions to the person. */
  isOnPanel: boolean
  readAt: number
  /** When its totals were last taken from the session. Its events tell them only when the agent stops. */
  countedAt: number
  reading?: Promise<void> | undefined
  bringing?: { endedAt: number | undefined; done: Promise<void> } | undefined
}

export type Plan = Omit<Dossier, 'codename'>

export type Way = {
  /** The folder it is about, when it is not the one this server was started in. */
  root?: string
  isOnPanel?: boolean
  signal?: AbortSignal
}

export type Fleet = ReturnType<typeof openFleet>

/** How far back a mission is still one of this project's. */
const RECENT_MS = 7 * 86_400_000
const MOST_LISTED = 20
/** The most agents Claude may have out at once. */
export const MOST_OUT = 5
const MOST_DOWNLOAD = 100_000_000
const COUNT_MS = 30_000

export class NotFound extends Error {}

const NO_CODE = 'This folder is not a git repository, so there is no code to send. Run `git init` in it first, or send the mission with send_code set to false.'

export function openFleet(options: {
  settings: Settings
  wire?: Wire
  computer?: Computer
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** How fast a rehearsal plays. */
  speed?: number
}) {
  const { settings, wire = overFetch, computer = thisComputer, now = Date.now, speed = 1 } = options
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const account = connect({ wire, credential: signIn(settings.apiKey), sleep, baseUrl: settings.baseUrl })
  const pretend = openTrainingCloud({ now, speed })
  const practice = connect({ wire: pretend.wire, credential: async () => ({ kind: 'key', value: 'training' }), sleep })
  const entries = new Map<string, Entry>()
  /** The folders missions were sent from, by the hash that stands for each on the account. */
  const homes = new Map([[settings.home, settings.root]])
  let scanned: { at: number; done: Promise<void> } | undefined
  let sending: Promise<unknown> = Promise.resolve()

  const apiOf = (id: string): Api => (pretend.sessions.has(id) ? practice : account)

  function keep(session: Session): Entry {
    const known = entries.get(session.id)
    if (known) return known
    const isTraining = pretend.sessions.has(session.id)
    const sentFrom = session.metadata[`${MARK}_home`] ?? ''
    const home = homes.has(sentFrom) ? sentFrom : settings.home
    const entry: Entry = {
      mission: newMission(session, {
        codename: clip(session.metadata[`${MARK}_codename`] ?? `Session ${session.id.slice(-6)}`, 60),
        home,
        root: homes.get(home) ?? settings.root,
        ...(isTraining ? { isTraining } : {}),
        now: now(),
      }),
      moments: [],
      isOnPanel: session.metadata[ON_PANEL] === '1',
      readAt: 0,
      countedAt: 0,
    }
    entries.set(session.id, entry)
    return entry
  }

  /** Folds in what happened since the last read, noting each moment as it goes by. */
  async function read(entry: Entry): Promise<void> {
    const { id } = entry.mission
    const wasOver = isOver(entry.mission)
    const events = await apiOf(id).events(id, readFrom(entry.mission))
    for (const event of events) {
      const before = entry.mission
      const after = applyAll(before, [event], now())
      if (after === before) continue
      entry.mission = after
      const note = (moment: Pick<Moment, 'id' | 'at' | 'kind' | 'what'>) => {
        if (!entry.moments.some(other => other.id === moment.id)) entry.moments.push({ ...moment, mission: id })
      }
      for (const ask of after.asks) {
        if (!before.asks.some(other => other.id === ask.id)) note({ id: ask.id, at: ask.at, kind: 'needs_you', what: ask.kind })
      }
      // Without new work in between, a second ending is the same ending.
      if (isOver(after) && !isOver(before)) note({ id: event.id, at: after.endedAt ?? now(), kind: 'finished', what: after.status })
    }
    entry.readAt = now()
    if (isOver(entry.mission) ? !wasOver || entry.countedAt < (entry.mission.endedAt ?? 0) : now() - entry.countedAt >= COUNT_MS) {
      // Its story is told already, so a total that cannot be read now waits for the next read.
      const session = await apiOf(id).session(id).catch(() => undefined)
      if (session) Object.assign(entry, { mission: applySession(entry.mission, session), countedAt: now() })
    }
  }

  async function refresh(entry: Entry, maxAgeMs: number): Promise<Entry> {
    if (now() - entry.readAt >= maxAgeMs) await (entry.reading ??= read(entry).finally(() => (entry.reading = undefined)))
    return entry
  }

  async function entryOf(id: string, maxAgeMs = 1_500): Promise<Entry> {
    const known = entries.get(id)
    try {
      return known ? await refresh(known, maxAgeMs) : await refresh(keep(await apiOf(id).session(id)), 0)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw new NotFound('There is no such mission on the account.')
      throw error
    }
  }

  async function sweep(): Promise<void> {
    const since = new Date(now() - RECENT_MS).toISOString()
    const ours = (await account.sessions(since))
      .filter(session => !session.archived_at && session.metadata[MARK] === '1' && homes.has(session.metadata[`${MARK}_home`] ?? ''))
      .slice(0, MOST_LISTED)
    const due = ours.filter(session => {
      const known = entries.get(session.id)
      return !known || !isOver(known.mission) || session.status === 'running'
    })
    for (let at = 0; at < due.length; at += 4) await Promise.all(due.slice(at, at + 4).map(session => refresh(keep(session), 1_500)))
  }

  async function wrap(entry: Entry): Promise<void> {
    const { id, root = settings.root, endedAt, status } = entry.mission
    // A file can take a few seconds to be listed after the agent stops.
    for (let tries = 0; ; tries++) {
      const { files, haul } = await collect({ api: apiOf(id), computer, root, mission: entry.mission, most: MOST_DOWNLOAD })
      // Sent on again meanwhile, it is about to leave other files.
      if (!isOver(entry.mission) || entry.mission.endedAt !== endedAt) return
      entry.mission = { ...entry.mission, files, haul }
      if (files.length || status !== 'done' || tries === 2) return
      await sleep(2_500)
    }
  }

  /** This project's missions, and what stands in the way of reading the account. */
  async function survey(maxAgeMs: number): Promise<{ missions: Mission[]; trouble?: unknown }> {
    if (!scanned || now() - scanned.at >= maxAgeMs) {
      const done = sweep()
      scanned = { at: now(), done }
      done.catch(() => (scanned = undefined))
    }
    const trouble = await scanned.done.then(() => undefined, (error: unknown) => error)
    // A rehearsal is not on the account.
    await Promise.all([...entries.values()].filter(entry => entry.mission.isTraining).map(entry => refresh(entry, 1_500)))
    return { missions: mine(), ...(trouble === undefined ? {} : { trouble }) }
  }

  /** The repository a folder is in, which its worktrees share. */
  async function repositoryOf(folder: string): Promise<string | undefined> {
    const ran = await computer.run(['git', '-C', folder, 'rev-parse', '--git-common-dir']).catch(() => undefined)
    const path = ran?.exitCode === 0 ? ran.stdout.trim() : ''
    if (!path) return undefined
    return (await computer.look(/^([\\/]|[A-Za-z]:)/.test(path) ? path : `${folder}/${path}`)).realPath
  }

  async function dispatch(plan: Plan, { root = settings.root, isOnPanel = false, signal }: Way): Promise<{ mission: Mission; kept: string[] }> {
    const { missions, trouble } = await survey(5_000)
    if (trouble) throw trouble
    const out = missions.filter(mission => !isOver(mission) && !mission.isTraining).length
    if (out >= MOST_OUT) throw new Error(`${out} missions are out already, and Claude may have at most ${MOST_OUT} at once. Wait for one, or stop one.`)
    const home = homeOf(root, settings.owner)
    const { session, kept } = await launch({
      api: account,
      dossier: { ...plan, codename: pickCodename(Math.random, missions.map(mission => mission.codename)) },
      home,
      model: settings.model,
      isOnPanel,
      ...(plan.sendsCode ? { code: { computer, top: await fleet.codeOf(root) } } : {}),
      ...(signal ? { signal } : {}),
    })
    homes.set(home, root)
    const entry = keep(session)
    entry.mission = { ...entry.mission, agentName: plan.agentName ?? 'field agent' }
    return { mission: entry.mission, kept }
  }

  const mine = (): Mission[] =>
    [...entries.values()]
      .map(entry => entry.mission)
      .filter(mission => mission.isOurs)
      .sort((one, other) => other.startedAt - one.startedAt)

  const fleet = {
    settings,
    computer,
    account,

    /** One mission as it stands. */
    look: async (id: string, maxAgeMs?: number): Promise<Mission> => (await entryOf(id, maxAgeMs)).mission,

    /** This project's missions, newest first. */
    scan: async (maxAgeMs = 5_000): Promise<Mission[]> => {
      const { missions, trouble } = await survey(maxAgeMs)
      if (trouble) throw trouble
      return missions
    },

    survey: () => survey(5_000),

    /** The mission a person or Claude means by a codename or a session id. */
    find: async (name: string): Promise<Mission> => {
      const wanted = name.trim()
      const id = /\b(?:sesn|session)_[A-Za-z0-9]{6,}\b/.exec(wanted)?.[0]
      if (id) return fleet.look(id)
      const isIt = (mission: Mission) => mission.codename.toLowerCase() === wanted.toLowerCase()
      const known = mine().find(isIt) ?? (await fleet.scan()).find(isIt)
      if (!known) throw new NotFound(`No mission in this project is called "${clip(wanted, 60)}". check_mission without a name lists them.`)
      return fleet.look(known.id)
    },

    isOurs: (id: string): boolean => entries.get(id)?.mission.isOurs === true,

    isOnPanel: (id: string): boolean => entries.get(id)?.isOnPanel === true,

    /** The top of the repository a mission takes its code from. */
    codeOf: async (root: string): Promise<string> => {
      const top = await topOf(computer, root)
      if (!top) throw new Error(NO_CODE)
      return top
    },

    /**
     * The folder a mission is about. A session can move after this server has
     * started, and the panel says where to. Another worktree of the same
     * repository is still this project. Any other folder is not.
     */
    folderFor: async (asked?: string): Promise<string> => {
      const folder = asked?.replace(/(?<=.)[\\/]+$/, '') || settings.root
      if (folder === settings.root) return folder
      const [here, there] = await Promise.all([repositoryOf(settings.root), repositoryOf(folder)])
      if (there && there === here) return folder
      throw new Error('This session has moved to another project than the one it started in, and missions from here would take the old code along. The person can send this one from /spymaster, or start Claude Code in that folder.')
    },

    /** Everything worth telling about this project's missions, oldest first. */
    moments: (): Moment[] =>
      [...entries.values()]
        .filter(entry => entry.mission.isOurs)
        .flatMap(entry => entry.moments)
        .sort((one, other) => one.at - other.at || (one.id < other.id ? -1 : 1)),

    /** Sends a mission. One at a time, so that the count of missions out is right for each. */
    send: (plan: Plan, way: Way = {}): Promise<{ mission: Mission; kept: string[] }> => {
      const sent = sending.then(() => dispatch(plan, way))
      sending = sent.catch(() => {})
      return sent
    },

    /** Sends the free rehearsal, which never leaves this process. */
    rehearse: async (): Promise<Mission> => {
      const { session } = await launch({
        api: practice,
        dossier: { codename: pickCodename(Math.random, mine().map(mission => mission.codename)), ...TRAINING, sendsCode: false },
        home: settings.home,
        model: settings.model,
      })
      return keep(session).mission
    },

    /** Answers one ask. False when someone else answered it first. */
    answer: async (id: string, ask: Ask, event: OutgoingEvent): Promise<boolean> => {
      const entry = await entryOf(id, Infinity)
      entry.mission = settle(entry.mission, ask.id)
      try {
        await apiOf(id).send(id, [event])
      } catch (error) {
        entry.mission = unsettle(entry.mission, ask)
        if (!(error instanceof ApiError) || error.status !== 400) throw error
        const events = await apiOf(id).events(id, new Date(ask.at).toISOString())
        const isAnswered = events.some(one => one.type.startsWith('user.') && (one['tool_use_id'] === ask.id || one['custom_tool_use_id'] === ask.id))
        if (!isAnswered) throw error
        entry.mission = settle(entry.mission, ask.id)
        return false
      }
      await refresh(entry, 0)
      return true
    },

    say: async (id: string, words: string): Promise<Mission> => {
      const entry = await entryOf(id, Infinity)
      await apiOf(id).send(id, [{ type: 'user.message', content: text(words) }])
      entry.mission = resume(entry.mission)
      return (await refresh(entry, 0)).mission
    },

    stop: async (id: string): Promise<Mission> => {
      await stopWork(apiOf(id), await fleet.look(id))
      return fleet.look(id, 0)
    },

    /** Brings the files of a mission that is over into the project. Asked twice for the same ending, it does the work once. */
    bring: async (id: string): Promise<Mission> => {
      const entry = await entryOf(id)
      if (!isOver(entry.mission)) return entry.mission
      const { endedAt } = entry.mission
      if (!entry.bringing || entry.bringing.endedAt !== endedAt || endedAt === undefined) {
        const done = wrap(entry)
        entry.bringing = { endedAt, done }
        done.catch(() => (entry.bringing = undefined))
      }
      await entry.bringing.done
      return entry.mission
    },
  }
  return fleet
}

