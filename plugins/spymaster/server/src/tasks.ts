/**
 * A mission as an MCP task. The task's id is the mission's session, its state
 * is read from the cloud each time, and what the agent asks for becomes a form
 * the person fills in. Claude keeps working and gets the outcome as the result
 * of the call that sent the mission.
 *
 * https://modelcontextprotocol.io/extensions/tasks
 */

import { inputRequired, inputResponse, type InputRequests, type InputResponses } from '@modelcontextprotocol/server'
import type { CreateTaskParams, DetailedTask, Task, TaskAccess, TaskStore } from '@modelcontextprotocol/server/ext/tasks'

import { readHomeFile, type HomeFile } from '../../lib/home.ts'
import { asRecord, clip, firstLine, isOver, turnDown, type Ask, type Mission } from '../../lib/mission.ts'
import { explain, text, type OutgoingEvent } from '../../lib/wire.ts'
import { NotFound, type Fleet } from './fleet.ts'
import { outcome, waitingFor } from './words.ts'

export const POLL_MS = 10_000
/** Claude Code takes at most this many questions from one task. */
const MOST_QUESTIONS = 16
/**
 * The principal of a client that can show forms. A task store hears nothing
 * else of a request, and a task that outlived this server has to learn it anew.
 */
export const SHOWS_FORMS = 'shows-forms'

type Watched = {
  createdAt: string
  changedAt: string
  shown?: string
  /** Whether the client can show a form. */
  canAsk: boolean
  /** Questions put to the person, by key. A key is used once. */
  asked: Map<string, { ask: Ask; isAnswered: boolean }>
  /** Asks this task leaves alone, since the person passed on them or answered elsewhere. */
  passed: Set<string>
}

/** Whether a client can show a form. An empty capability is the older way to say so. */
export function showsForms(capabilities: unknown): boolean {
  const elicitation = asRecord(capabilities)['elicitation']
  if (elicitation === undefined || elicitation === null) return false
  return !Object.keys(asRecord(elicitation)).length || asRecord(elicitation)['form'] !== undefined
}

export function missionTasks(fleet: Fleet, now: () => number = Date.now): TaskStore {
  const watched = new Map<string, Watched>()

  const stateOf = (id: string): Watched => {
    let one = watched.get(id)
    if (!one) {
      const at = new Date(now()).toISOString()
      one = { createdAt: at, changedAt: at, canAsk: false, asked: new Map(), passed: new Set() }
      watched.set(id, one)
    }
    return one
  }

  const present = (id: string, message: string) => {
    const one = stateOf(id)
    if (one.shown !== message) Object.assign(one, { shown: message, changedAt: new Date(now()).toISOString() })
    return { taskId: id, createdAt: one.createdAt, lastUpdatedAt: one.changedAt, ttlMs: null, pollIntervalMs: POLL_MS, statusMessage: clip(message, 200) }
  }

  /** The open questions, each under a key it keeps until it is answered. */
  async function questions(mission: Mission, one: Watched): Promise<InputRequests> {
    const requests: InputRequests = {}
    for (const ask of mission.asks) {
      if (one.passed.has(ask.id)) continue
      const open = [...one.asked].find(([, asked]) => asked.ask.id === ask.id && !asked.isAnswered)
      if (!open && one.asked.size >= MOST_QUESTIONS) continue
      let file: HomeFile | undefined
      if (ask.kind === 'file') {
        file = await fileFor(mission, ask.path)
        if ('refusal' in file) {
          // If this does not get through, the next look tries again.
          await fleet.answer(mission.id, ask, turnDown(ask, file.refusal)).catch(() => {})
          continue
        }
      }
      const key = open?.[0] ?? (one.asked.has(ask.id) ? `${ask.id}-${one.asked.size}` : ask.id)
      one.asked.set(key, { ask, isAnswered: false })
      requests[key] = form(mission, ask, file)
    }
    return requests
  }

  /** A mission by its task's id, which says enough for a task of an earlier run of this server. */
  async function missionOf(id: string, maxAgeMs?: number): Promise<Mission | undefined> {
    if (!watched.has(id) && !/^(sesn|session)_\w+$/.test(id)) return undefined
    try {
      return await fleet.look(id, maxAgeMs)
    } catch (error) {
      if (error instanceof NotFound) return undefined
      throw error
    }
  }

  return {
    async create({ context, clientCapabilities }: CreateTaskParams): Promise<Task> {
      // It is out and paid for, so nothing after that may fail the call: this reads no more than is known.
      const mission = await fleet.look(String(context?.['mission']), Infinity)
      stateOf(mission.id).canAsk = showsForms(clientCapabilities)
      return { ...present(mission.id, `${mission.codename} is on its way: ${mission.title}`), status: 'working' }
    },

    async get(id, access?: TaskAccess): Promise<DetailedTask | undefined> {
      let mission: Mission | undefined
      try {
        mission = await missionOf(id, POLL_MS / 4)
      } catch (error) {
        // The mission goes on without us. The next read may get through.
        return { ...present(id, `Lost touch, and trying again. ${explain(error)}`), status: 'working' }
      }
      if (!mission) return undefined
      const one = stateOf(id)
      one.canAsk ||= access?.principal === SHOWS_FORMS
      const { codename } = mission
      if (isOver(mission)) {
        const isHome = fleet.bring(id).then(() => true, () => true)
        if (!(await Promise.race([isHome, soon()]))) return { ...present(id, `${codename} is back. Bringing its files home.`), status: 'working' }
        mission = await fleet.look(id, Infinity)
        return {
          ...present(id, `${codename}: ${mission.reason ?? 'finished'}`),
          status: 'completed',
          result: { content: text(outcome(mission, now())), ...(mission.status === 'failed' ? { isError: true } : {}) },
        }
      }
      if (mission.asks.length && one.canAsk && !fleet.isOnPanel(id)) {
        const requests = await questions(mission, one)
        if (Object.keys(requests).length) {
          return { ...present(id, `${codename} is waiting for ${waitingFor(mission.asks[0]!)}`), status: 'input_required', inputRequests: requests }
        }
      }
      const [ask] = mission.asks
      const step = mission.log.at(-1)?.text
      const isForClaude = ask?.kind === 'question-for-session' && !fleet.isOnPanel(id)
      return { ...present(id, ask ? `${codename} is waiting for ${waitingFor(ask)}${isForClaude ? `, which Claude can give with message_mission (question_id ${ask.id})` : ''}` : `${codename}${step ? `: ${firstLine(step)}` : ' is on its way'}`), status: 'working' }
    },

    async update(id, responses: InputResponses): Promise<boolean> {
      const mission = await missionOf(id)
      if (!mission) return false
      const one = stateOf(id)
      for (const key of Object.keys(responses)) {
        // A question an earlier run of this server asked has the ask's own id for its key.
        const ask = mission.asks.find(other => other.id === key)
        const asked = one.asked.get(key) ?? (ask && { ask, isAnswered: false })
        // Answered twice, or never asked: there is nothing to do, and the rest still counts.
        if (!asked || asked.isAnswered) continue
        const event = read(asked.ask, responses, key)
        one.asked.set(key, { ...asked, isAnswered: true })
        if (event === 'pass') {
          one.passed.add(asked.ask.id)
          continue
        }
        // The file is read again, since it may have changed while the person was looking.
        const send = event === 'file' ? await fileAnswer(mission, asked.ask) : event
        // An answer that is lost leaves the ask open, and it is put to the person again under a new key.
        await fleet.answer(id, asked.ask, send).catch(() => {})
      }
      return true
    },

    async cancel(id): Promise<boolean> {
      const mission = await missionOf(id)
      if (!mission) return false
      if (!isOver(mission)) await fleet.stop(id)
      return true
    },
  }

  function fileFor(mission: Mission, path: string): Promise<HomeFile> {
    return readHomeFile(fleet.computer, mission.root ?? fleet.settings.root, path)
  }

  async function fileAnswer(mission: Mission, ask: Ask): Promise<OutgoingEvent> {
    const file = ask.kind === 'file' ? await fileFor(mission, ask.path) : { refusal: 'That is not a file.' }
    return 'refusal' in file ? turnDown(ask, file.refusal) : result(ask, file.text)
  }
}

/** Long enough for small files to come home within one read of the task. */
const soon = () => new Promise<false>(resolve => setTimeout(() => resolve(false), 5_000).unref())

const result = (ask: Ask, words: string): OutgoingEvent => ({ type: 'user.custom_tool_result', custom_tool_use_id: ask.id, content: text(words || '(empty)') })

const PREVIEW = 600

type Form = Extract<Parameters<typeof inputRequired.elicit>[0]['requestedSchema'], { properties: unknown }>

/** The form for one question. A choice is always a field: closing a form means something else in every app. */
function form(mission: Mission, ask: Ask, file?: HomeFile) {
  const who = `${mission.codename}, on "${mission.title}",`
  const pick = (title: string, yes: string, no: string) => ({ type: 'string' as const, title, enum: [yes, no], default: no })
  const field = (title: string) => ({ type: 'string' as const, title, maxLength: 4000 })
  const show = (message: string, properties: Form['properties'], required: string[]) =>
    inputRequired.elicit({ message, requestedSchema: { type: 'object', properties, required } })

  switch (ask.kind) {
    case 'approve':
      return show(`${who} wants to ${ask.isOutside ? `use ${ask.tool}, which works outside its container, with` : `run ${ask.tool} in its container`}:\n\n${ask.detail}`, { decision: pick('Allow it?', ALLOW, REFUSE) }, ['decision'])
    case 'file': {
      const found = file && 'text' in file ? file : { text: '', isIgnored: false }
      return show(
        `${who} wants to read ${ask.path} from your computer. Its reason: ${ask.why || 'none given'}\n\nThe file starts:\n${clip(found.text, PREVIEW)}${more(found.text)}${found.isIgnored ? '\n\nGit ignores this file, so check that nothing in it is private.' : ''}`,
        { decision: pick('Send it?', SEND, KEEP) },
        ['decision'],
      )
    }
    case 'question-for-you':
      return show(
        `${who} asks you: ${ask.question}`,
        ask.choices.length > 1
          ? { choice: { type: 'string', title: 'Your answer', enum: [...new Set([...ask.choices, OTHER])] }, answer: field('In your own words') }
          : { answer: field('Your answer') },
        ask.choices.length > 1 ? ['choice'] : ['answer'],
      )
    case 'question-for-session':
      return show(`${who} asks about this project: ${ask.question}\n\nTo have Claude answer it, leave this empty and ask Claude to: nothing tells it by itself.`, { answer: field('Your answer') }, [])
    case 'foreign':
      return show(`${who} called ${ask.tool}, a tool of its own that Spymaster cannot run. Its input:\n\n${ask.detail}`, { answer: field('What the tool should return') }, [])
  }
}

const more = (text: string): string => {
  const left = Array.from(text).length - PREVIEW
  return left > 0 ? `\n\n(${left} more characters are not shown here.)` : ''
}

const ALLOW = 'Allow'
const REFUSE = 'Refuse'
const SEND = 'Send it'
const KEEP = 'Keep it here'
const OTHER = 'Something else'

/** What a filled-in form means: an event for the cloud, a file to send, or a question left for someone else. */
function read(ask: Ask, responses: InputResponses, key: string): OutgoingEvent | 'pass' | 'file' {
  const response = inputResponse(responses, key)
  const filled = response.kind === 'elicit' && response.action === 'accept' ? asRecord(response.content) : {}
  const said = (name: string) => (typeof filled[name] === 'string' ? (filled[name] as string).trim() : '')
  switch (ask.kind) {
    case 'approve':
      return said('decision') === ALLOW
        ? { type: 'user.tool_confirmation', tool_use_id: ask.id, result: 'allow' }
        : turnDown(ask, 'The person who sent you said no to this. Carry on without it, or ask them why.')
    case 'file':
      return said('decision') === SEND ? 'file' : turnDown(ask, 'The person kept that file at home. Carry on without it.')
    case 'question-for-you': {
      const choice = said('choice')
      const answer = [choice === OTHER ? '' : choice, said('answer')].filter(Boolean).join('. ')
      return answer ? result(ask, answer) : 'pass'
    }
    case 'question-for-session':
    case 'foreign':
      return said('answer') ? result(ask, said('answer')) : 'pass'
  }
}
