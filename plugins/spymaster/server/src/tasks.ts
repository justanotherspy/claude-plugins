/**
 * A mission as an MCP task. The task's id is the mission's session, its state
 * is read from the cloud each time, and what the agent asks for becomes a form
 * the person fills in. Claude keeps working and gets the outcome as the result
 * of the call that sent the mission.
 *
 * https://modelcontextprotocol.io/extensions/tasks
 */

import { inputRequired, inputResponse, ProtocolError, ProtocolErrorCode, type InputRequests, type InputResponses } from '@modelcontextprotocol/server'
import type { CreateTaskParams, DetailedTask, Task, TaskStore } from '@modelcontextprotocol/server/ext/tasks'

import { hideKeys, readHomeFile, type HomeFile } from '../../lib/home.ts'
import { asRecord, clip, firstLine, isOver, type Ask, type Mission } from '../../lib/mission.ts'
import { explain, text, type OutgoingEvent } from '../../lib/wire.ts'
import { NotFound, type Fleet } from './fleet.ts'
import { outcome, waitingFor } from './words.ts'

export const POLL_MS = 10_000
/** Claude Code takes at most this many questions from one task. */
const MOST_QUESTIONS = 16

type Watched = {
  createdAt: string
  changedAt: string
  shown?: string
  /** Whether questions may go to the person as forms from here. */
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
        file = await readHomeFile(fleet.computer, fleet.settings.root, ask.path)
        if ('refusal' in file) {
          await fleet.answer(mission.id, ask, result(ask, file.refusal, true))
          continue
        }
      }
      const key = open?.[0] ?? (one.asked.has(ask.id) ? `${ask.id}-${one.asked.size}` : ask.id)
      one.asked.set(key, { ask, isAnswered: false })
      requests[key] = form(mission, ask, file)
    }
    return requests
  }

  return {
    async create({ context, clientCapabilities }: CreateTaskParams): Promise<Task> {
      const mission = await fleet.look(String(context?.['mission']))
      const one = stateOf(mission.id)
      one.canAsk = context?.['usesPanel'] !== true && showsForms(clientCapabilities)
      return { ...present(mission.id, `${mission.codename} is on its way: ${mission.title}`), status: 'working' }
    },

    async get(id): Promise<DetailedTask | undefined> {
      if (!watched.has(id) && !/^(sesn|session)_\w+$/.test(id)) return undefined
      let mission: Mission
      try {
        mission = await fleet.look(id, POLL_MS / 4)
      } catch (error) {
        if (error instanceof NotFound) return undefined
        // The mission goes on without us. The next read may get through.
        return { ...present(id, `Lost touch, and trying again. ${explain(error)}`), status: 'working' }
      }
      const one = stateOf(id)
      const { codename } = mission
      if (isOver(mission)) {
        if (!mission.haul && mission.status !== 'stopped') {
          const isHome = fleet.bring(id).then(() => true, () => true)
          if (!(await Promise.race([isHome, soon()]))) return { ...present(id, `${codename} is back. Bringing its files home.`), status: 'working' }
          mission = await fleet.look(id)
        }
        return {
          ...present(id, `${codename}: ${mission.reason ?? 'finished'}`),
          status: 'completed',
          result: { content: text(outcome(mission, now())), ...(mission.status === 'failed' ? { isError: true } : {}) },
        }
      }
      if (mission.asks.length && one.canAsk) {
        const requests = await questions(mission, one)
        if (Object.keys(requests).length) {
          return { ...present(id, `${codename} is waiting for ${waitingFor(mission.asks[0]!)}`), status: 'input_required', inputRequests: requests }
        }
      }
      const [ask] = mission.asks
      const step = mission.log.at(-1)?.text
      return { ...present(id, ask ? `${codename} is waiting for ${waitingFor(ask)}` : `${codename}${step ? `: ${firstLine(step)}` : ' is on its way'}`), status: 'working' }
    },

    async update(id, responses: InputResponses): Promise<boolean> {
      const one = watched.get(id)
      if (!one) return false
      const answers = Object.keys(responses).map(key => {
        const asked = one.asked.get(key)
        if (!asked || asked.isAnswered) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No question ${clip(key, 80)} is open.`)
        return { asked, event: read(asked.ask, responses, key) }
      })
      for (const { asked, event } of answers) {
        asked.isAnswered = true
        if (event === 'pass') {
          one.passed.add(asked.ask.id)
          continue
        }
        // The file is read again, since it may have changed while the person was looking.
        const send = event === 'file' ? await fileAnswer(asked.ask) : event
        await fleet.answer(id, asked.ask, send)
      }
      return true
    },

    async cancel(id): Promise<boolean> {
      if (!watched.has(id)) return false
      if (!isOver(await fleet.look(id))) await fleet.stop(id)
      return true
    },
  }

  async function fileAnswer(ask: Ask): Promise<OutgoingEvent> {
    const file = ask.kind === 'file' ? await readHomeFile(fleet.computer, fleet.settings.root, ask.path) : { refusal: 'That is not a file.' }
    return 'refusal' in file ? result(ask, file.refusal, true) : result(ask, file.text)
  }
}

/** Long enough for small files to come home within one read of the task. */
const soon = () => new Promise<false>(resolve => setTimeout(() => resolve(false), 5_000).unref())

const result = (ask: Ask, words: string, isError = false): OutgoingEvent => ({
  type: 'user.custom_tool_result',
  custom_tool_use_id: ask.id,
  content: text(words || '(empty)'),
  ...(isError ? { is_error: true } : {}),
})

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
      return show(`${who} wants to run ${ask.tool} in its container:\n\n${ask.detail}`, { decision: pick('Allow it?', ALLOW, REFUSE) }, ['decision'])
    case 'file': {
      const found = file && 'text' in file ? file : { text: '', isIgnored: false }
      return show(
        `${who} wants to read ${ask.path} from your computer. Its reason: ${ask.why || 'none given'}\n\nThe file starts:\n${clip(found.text, PREVIEW)}${found.isIgnored ? '\n\nGit ignores this file, so check that nothing in it is private.' : ''}`,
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
      return show(`${who} asks about this project: ${ask.question}\n\nLeave the answer empty to let Claude answer it.`, { answer: field('Your answer') }, [])
    case 'foreign':
      return show(`${who} called ${ask.tool}, a tool of its own that Spymaster cannot run. Its input:\n\n${ask.detail}`, { answer: field('What the tool should return') }, [])
  }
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
  const said = (name: string) => (typeof filled[name] === 'string' ? hideKeys((filled[name] as string).trim()) : '')
  switch (ask.kind) {
    case 'approve':
      return said('decision') === ALLOW
        ? { type: 'user.tool_confirmation', tool_use_id: ask.id, result: 'allow' }
        : { type: 'user.tool_confirmation', tool_use_id: ask.id, result: 'deny', deny_message: 'The person who sent you said no to this. Carry on without it, or ask them why.' }
    case 'file':
      return said('decision') === SEND ? 'file' : result(ask, 'The person kept that file at home. Carry on without it.', true)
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
