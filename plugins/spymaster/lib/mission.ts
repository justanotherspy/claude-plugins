/**
 * A mission is one Managed Agents session as Spymaster shows it. `apply` folds
 * the session's events into it, one at a time and each at most once, so the
 * same history always gives the same mission however it arrived.
 */

import type { Mission, MissionAsk as Ask, MissionGoal as Goal, MissionLine as Line, MissionStatus as Status } from '../types/index.d.ts'
import { cents, text, type AgentEvent, type Api, type OutgoingEvent, type Session } from './wire.ts'

export type { Ask, Goal, Line, Mission, Status }

export const HOME_TOOLS = { askSession: 'ask_home', askPerson: 'ask_handler', readFile: 'read_home_file' } as const

const KEEP_LINES = 80
const KEEP_BEATS = 240
const KEEP_SEEN = 300
const LONGEST_LINE = 400
const LONGEST_REPORT = 12_000
const LONGEST_TITLE = 120
/** Asks an agent to stop the workflow runs an interrupt leaves going. */
export const STOP_RUNS = 'The person who sent you has stopped this mission. Stop all of your workflow runs now, then end your turn.'

/** How far before the last event a read starts, for events that settle late. */
const OVERLAP_MS = 10_000

export function newMission(
  session: Session,
  about: { codename: string; agentName?: string; home?: string; root?: string; isTraining?: boolean; now: number },
): Mission {
  const cap = session.budget ? cents(session.budget.max_list_cost) : undefined
  return {
    id: session.id,
    codename: about.codename,
    title: clip(session.title ?? 'Untitled session', LONGEST_TITLE),
    agentId: session.agent.id,
    agentName: about.agentName ?? session.agent.name ?? 'agent',
    home: about.home ?? session.metadata['spymaster_home'] ?? '',
    ...(about.root === undefined ? {} : { root: about.root }),
    // A colleague's mission on the same account is not this person's to answer.
    ...(session.metadata['spymaster'] === '1' && about.home !== undefined && session.metadata['spymaster_home'] === about.home ? { isOurs: true } : {}),
    startedAt: Date.parse(session.created_at) || about.now,
    status: session.status === 'terminated' ? 'failed' : session.status === 'idle' ? 'done' : 'running',
    spentCents: cents(session.usage?.list_cost),
    ...(cap === undefined ? {} : { capCents: cap }),
    activeSeconds: session.usage?.active_seconds ?? 0,
    log: [],
    beats: [],
    asks: [],
    runs: [],
    trust: { answers: false, files: false },
    ...(about.isTraining ? { isTraining: true } : {}),
    seen: [],
    settled: [],
  }
}

/** Where the next read of a mission's events starts. */
export function readFrom(mission: Mission): string | undefined {
  const at = mission.cursor ? Date.parse(mission.cursor) : NaN
  return Number.isNaN(at) ? undefined : new Date(at - OVERLAP_MS).toISOString()
}

/** What tells an event from the others. An interrupt can come without an id. */
const markOf = (event: AgentEvent): string => event.id || `${event.type} ${event.processed_at ?? ''}`

export function applyAll(mission: Mission, events: AgentEvent[], now: number): Mission {
  const known = new Set(mission.seen)
  const fresh = events.filter(event => !known.has(markOf(event)) && (known.add(markOf(event)), true))
  return fresh.length ? fresh.reduce((state, event) => apply(state, event, now), mission) : mission
}

function apply(before: Mission, event: AgentEvent, now: number): Mission {
  const at = event.processed_at ? Date.parse(event.processed_at) || now : now
  const mission: Mission = {
    ...before,
    log: [...before.log],
    asks: [...before.asks],
    beats: [...before.beats, at].slice(-KEEP_BEATS),
    seen: [...before.seen, markOf(event)].slice(-KEEP_SEEN),
    ...(event.processed_at && (!before.cursor || event.processed_at > before.cursor) ? { cursor: event.processed_at } : {}),
  }
  const note = (kind: Line['kind'], value: string) => {
    const line = value.trim()
    if (line) mission.log = [...mission.log, { at, kind, text: clip(line, LONGEST_LINE) }].slice(-KEEP_LINES)
  }
  const drop = (id: unknown) => {
    mission.asks = mission.asks.filter(ask => ask.id !== id)
  }
  const wait = (ask: Ask) => {
    if (mission.settled.includes(ask.id)) return
    mission.asks = [...mission.asks.filter(other => other.id !== ask.id), ask]
    mission.status = 'needs-you'
  }
  const finish = (status: Status, reason?: string) => {
    mission.status = status
    mission.endedAt = at
    mission.asks = []
    if (reason) mission.reason = reason
    else delete mission.reason
  }

  switch (event.type) {
    case 'agent.message': {
      const said = readText(event['content'])
      note('say', said)
      if (said.trim()) mission.report = clip(said.trim(), LONGEST_REPORT)
      break
    }
    case 'agent.tool_use':
    case 'agent.mcp_tool_use': {
      const name = String(event['name'])
      const tool = clip(event.type === 'agent.mcp_tool_use' ? `${String(event['mcp_server_name'])}: ${name}` : name, 120)
      const input = asRecord(event['input'])
      note('do', describe(tool, input))
      if (event['evaluated_permission'] === 'ask') {
        const isBuiltIn = event.type === 'agent.tool_use'
        wait({ id: event.id, at, kind: 'approve', tool, detail: detail(input, isBuiltIn), ...(isBuiltIn ? {} : { isOutside: true }) })
      }
      if (event['evaluated_permission'] === 'deny') note('bad', 'The cloud refused that one.')
      break
    }
    case 'agent.custom_tool_use': {
      const name = String(event['name'])
      const input = asRecord(event['input'])
      if (event['evaluated_permission'] === 'deny') break
      if (event['evaluated_permission'] === 'ask') {
        wait({ id: event.id, at, kind: 'approve', tool: name, detail: detail(input), isOutside: true, custom: { name, input } })
        break
      }
      const ask = readAsk(event.id, at, name, input)
      note('do', say(ask))
      wait(ask)
      break
    }
    case 'agent.tool_result':
      if (event['is_error'] === true) note('bad', firstLine(readText(event['content'])))
      drop(event['tool_use_id'])
      break
    case 'agent.mcp_tool_result':
      drop(event['mcp_tool_use_id'] ?? event['tool_use_id'])
      break
    case 'user.tool_confirmation': {
      const id = event['tool_use_id']
      const asked = mission.asks.find(ask => ask.id === id) ?? before.asks.find(ask => ask.id === id)
      const isAllowed = event['result'] === 'allow'
      drop(id)
      note('home', isAllowed ? 'Approved.' : 'Refused.')
      // An approved custom tool still waits for home to run it.
      if (isAllowed && asked?.kind === 'approve' && asked.custom) {
        mission.settled = mission.settled.filter(other => other !== id)
        wait(readAsk(asked.id, at, asked.custom.name, asked.custom.input))
      }
      break
    }
    case 'user.custom_tool_result':
      drop(event['custom_tool_use_id'])
      note('home', firstLine(readText(event['content'])))
      break
    case 'user.message':
      if (readText(event['content']) === STOP_RUNS) {
        note('you', 'Told it to stop its team.')
        break
      }
      note('you', firstLine(readText(event['content'])))
      delete mission.isStopping
      break
    case 'user.interrupt':
      note('you', 'Stopped the agent.')
      if (mission.runs.length) {
        // It ends the agent's turn, and none of the teams it has at work.
        mission.isStopping = true
        break
      }
      mission.asks = []
      mission.reason = 'You stopped it.'
      mission.status = 'stopped'
      break
    case 'user.define_outcome':
      mission.goal = {
        description: String(event['description'] ?? ''),
        rounds: Number(event['max_iterations'] ?? 3),
        round: 0,
        isGrading: false,
      }
      break
    case 'span.outcome_evaluation_start':
      if (mission.goal) mission.goal = { ...mission.goal, round: Number(event['iteration'] ?? 0), isGrading: true }
      note('note', 'The grader is checking the work.')
      break
    case 'span.outcome_evaluation_end': {
      const verdict = String(event['result'])
      const explanation = String(event['explanation'] ?? '')
      if (mission.goal) {
        mission.goal = { ...mission.goal, round: Number(event['iteration'] ?? 0), isGrading: false, verdict, explanation }
      }
      note(verdict === 'satisfied' ? 'good' : 'note', `${VERDICTS[verdict] ?? verdict} ${firstLine(explanation)}`)
      break
    }
    case 'session.status_running':
      if (isOver(before)) {
        sendOn(mission)
        // It woke to hear that its team was stopped.
        if (before.isStopping) mission.isStopping = true
      }
      mission.status = mission.asks.length ? 'needs-you' : 'running'
      break
    case 'session.status_idle': {
      const why = asRecord(event['stop_reason'])['type']
      if (why === 'requires_action') mission.status = mission.asks.length ? 'needs-you' : 'running'
      else if (why === 'retries_exhausted') finish('failed', 'The model kept failing, so the agent gave up.')
      else if (why === 'budget_reached') finish('capped', 'It reached its spending cap.')
      else if (why === 'refusal') finish('failed', 'The model declined to go on.')
      else if (before.status === 'stopped' || (mission.isStopping && !mission.runs.length)) finish('stopped', 'You stopped it.')
      else if (mission.runs.length) mission.status = 'running'
      else finish('done', endOfGoal(mission.goal))
      break
    }
    case 'session.status_rescheduled':
      note('note', 'The cloud moved the agent to another machine.')
      break
    case 'session.status_terminated':
      finish('failed', 'The session ended for good.')
      break
    case 'session.error': {
      const error = asRecord(event['error'])
      const retry = asRecord(error['retry_status'])['type']
      note('bad', `${String(error['message'] ?? 'Something went wrong.')}${retry === 'retrying' ? ' Trying again.' : ''}`)
      break
    }
    case 'session.usage': {
      const usage = asRecord(event['usage'])
      const spent = cents(usage['list_cost'] as Parameters<typeof cents>[0])
      mission.spentCents = Math.max(mission.spentCents, spent)
      if (typeof usage['active_seconds'] === 'number') mission.activeSeconds = usage['active_seconds']
      readCap(mission, event['budget'])
      break
    }
    case 'session.updated':
      if ('budget' in event) readCap(mission, event['budget'])
      if (typeof event['title'] === 'string') mission.title = clip(event['title'], LONGEST_TITLE)
      break
    case 'session.thread_created':
      note('note', `Brought in another agent${event['agent_name'] ? `: ${String(event['agent_name'])}` : ''}.`)
      break
    case 'workflow_run.created': {
      const phases = Array.isArray(event['phases']) ? event['phases'].map(asRecord) : []
      const run = {
        id: String(event['workflow_run_id']),
        name: clip(String(event['name'] ?? 'workflow'), 80),
        phases: Object.fromEntries(phases.map(phase => [String(phase['id']), clip(String(phase['name']), 80)])),
      }
      mission.runs = [...mission.runs.filter(other => other.id !== run.id), run]
      note('note', `Started a team on "${run.name}"${phases.length ? ` in ${phases.length} phases` : ''}.`)
      break
    }
    case 'workflow_run.phase_started': {
      const run = mission.runs.find(other => other.id === event['workflow_run_id'])
      note('do', `${run?.name ?? 'The team'}: ${run?.phases[String(event['workflow_run_phase_id'])] ?? 'next phase'}`)
      break
    }
    case 'workflow_run.status_ended': {
      const run = mission.runs.find(other => other.id === event['workflow_run_id'])
      mission.runs = mission.runs.filter(other => other !== run)
      const how = asRecord(event['result'])['type']
      note(how === 'error' ? 'bad' : 'note', `The team on "${run?.name ?? 'a workflow'}" ${how === 'completed' ? 'finished' : how === 'error' ? 'hit an error' : 'was stopped'}.`)
      // Once it is told to stop, the agent may get no turn of its own to end.
      if (mission.isStopping && !mission.runs.length) finish('stopped', 'You stopped it.')
      break
    }
  }
  return mission
}

/** Lets go of how a mission ended, and of what it left, since it is about to leave more. */
function sendOn(mission: Mission): void {
  delete mission.endedAt
  delete mission.reason
  delete mission.isRead
  delete mission.isStopping
  delete mission.files
  delete mission.haul
}

/** A finished mission that was sent on again, ahead of the API saying so. */
export function resume(before: Mission): Mission {
  const mission: Mission = { ...before, status: before.asks.length ? 'needs-you' : 'running' }
  if (isOver(before)) sendOn(mission)
  return mission
}

/** A mission as it was before any of its events were read. */
export function startOver({ isGone: _isGone, cursor: _cursor, goal: _goal, ...before }: Mission): Mission {
  const mission: Mission = { ...before, status: 'running', log: [], beats: [], asks: [], runs: [], seen: [], settled: [] }
  sendOn(mission)
  return mission
}

/** What turns an ask down, for a reason the agent hears. */
export const turnDown = (ask: Ask, why: string): OutgoingEvent =>
  ask.kind === 'approve'
    ? { type: 'user.tool_confirmation', tool_use_id: ask.id, result: 'deny', deny_message: why }
    : { type: 'user.custom_tool_result', custom_tool_use_id: ask.id, content: text(why), is_error: true }

/** Stops the agent, and the teams that an interrupt would leave at work. */
export async function stopWork(api: Api, mission: Mission): Promise<void> {
  await api.send(mission.id, [{ type: 'user.interrupt' }])
  if (!mission.runs.length) return
  // A team ends when the agent ends it, and the agent hears nothing while a call waits for an answer.
  for (const ask of mission.asks) await api.send(mission.id, [turnDown(ask, 'The person who sent you has stopped this mission.')]).catch(() => {})
  await api.send(mission.id, [{ type: 'user.message', content: text(STOP_RUNS) }])
}

/** Marks an ask answered from here, ahead of the API echoing the answer. */
export function settle(mission: Mission, askId: string): Mission {
  const asks = mission.asks.filter(ask => ask.id !== askId)
  return {
    ...mission,
    asks,
    settled: [...mission.settled, askId].slice(-KEEP_SEEN),
    status: mission.status === 'needs-you' && !asks.length ? 'running' : mission.status,
  }
}

/** Puts an ask back when its answer did not get through. */
export function unsettle(mission: Mission, ask: Ask): Mission {
  return {
    ...mission,
    asks: [...mission.asks.filter(other => other.id !== ask.id), ask],
    settled: mission.settled.filter(id => id !== ask.id),
    status: 'needs-you',
  }
}

/** Takes the running totals from the session, which counts them exactly. */
export function applySession(mission: Mission, session: Session): Mission {
  const next = {
    ...mission,
    title: session.title ? clip(session.title, LONGEST_TITLE) : mission.title,
    spentCents: Math.max(mission.spentCents, cents(session.usage?.list_cost)),
    activeSeconds: Math.max(mission.activeSeconds, session.usage?.active_seconds ?? 0),
  }
  readCap(next, session.budget)
  return next
}

function readCap(mission: Mission, budget: unknown): void {
  const limit = asRecord(budget)['max_list_cost']
  if (limit) mission.capCents = cents(limit as Parameters<typeof cents>[0])
  else if (budget === null) delete mission.capCents
}

/** How a mission stands, in words for a person. */
export const STANDING: Record<Status, string> = {
  running: 'working',
  'needs-you': 'needs an answer',
  done: 'back',
  stopped: 'stopped',
  capped: 'at its cap',
  failed: 'failed',
}

export const isOver = (mission: Mission): boolean => mission.status !== 'running' && mission.status !== 'needs-you'

const VERDICTS: Record<string, string> = {
  satisfied: 'The work meets the goal.',
  needs_revision: 'Sent back for another round.',
  max_iterations_reached: 'Out of rounds, and the goal is not met.',
  failed: 'The grader could not pass this work.',
  interrupted: 'Grading was stopped.',
}

const endOfGoal = (goal: Goal | undefined): string | undefined =>
  goal?.verdict && goal.verdict !== 'satisfied' ? VERDICTS[goal.verdict] : undefined

function readAsk(id: string, at: number, name: string, input: Record<string, unknown>): Ask {
  const field = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
  if (name === HOME_TOOLS.askSession) return { id, at, kind: 'question-for-session', question: clip(field('question'), 2000) }
  if (name === HOME_TOOLS.askPerson) {
    const choices = Array.isArray(input['choices'])
      ? input['choices'].filter(choice => typeof choice === 'string').map(choice => clip(firstLine(choice), 60))
      : []
    return { id, at, kind: 'question-for-you', question: clip(field('question'), 2000), choices: choices.slice(0, 4) }
  }
  if (name === HOME_TOOLS.readFile) return { id, at, kind: 'file', path: clip(field('path'), 500), why: clip(field('why'), 500) }
  return { id, at, kind: 'foreign', tool: name, detail: detail(input) }
}

/** What an ask wants, in one sentence. */
export function say(ask: Ask): string {
  switch (ask.kind) {
    case 'approve':
      return `Wants to run ${ask.tool}${brief(ask.detail)}`
    case 'question-for-session':
      return `Asks this session: ${ask.question}`
    case 'question-for-you':
      return `Asks you: ${ask.question}`
    case 'file':
      return `Wants a file from your computer: ${ask.path}${ask.why ? ` (${ask.why})` : ''}`
    case 'foreign':
      return `Called its own tool ${ask.tool}${brief(ask.detail)}`
  }
}

const brief = (words: string): string => (words ? `: ${clip(firstLine(words), 200)}${words.trim().includes('\n') ? ' …' : ''}` : '')

function describe(tool: string, input: Record<string, unknown>): string {
  const path = String(input['file_path'] ?? input['path'] ?? '')
  switch (tool) {
    case 'bash':
      return `$ ${firstLine(String(input['command'] ?? 'restarts its shell'))}`
    case 'read':
      return `Reads ${path}`
    case 'write':
      return `Writes ${path}`
    case 'edit':
      return `Edits ${path}`
    case 'glob':
    case 'grep':
      return `Searches for ${String(input['pattern'] ?? '')}`
    case 'web_fetch':
      return `Opens ${String(input['url'] ?? '')}`
    case 'web_search':
      return `Searches the web for ${String(input['query'] ?? '')}`
    default:
      return `Uses ${tool}`
  }
}

const LONGEST_DETAIL = 4000

/**
 * All of what a tool was given, for the person who decides on it. One value
 * stands alone only where it is the whole of a built-in tool's input, since an
 * agent picks the names and could add a harmless one to hide the rest.
 */
function detail(input: Record<string, unknown>, isBuiltIn = false): string {
  const [only, ...rest] = Object.entries(input)
  const whole = isBuiltIn && only && !rest.length && typeof only[1] === 'string' ? only[1] : JSON.stringify(input, null, 2)
  const more = Array.from(whole).length - LONGEST_DETAIL
  return [
    clip(whole, LONGEST_DETAIL),
    ...(more > 0 ? [`(${more} more characters are not shown here. The Console has all of it.)`] : []),
    ...(hidesText(whole) ? ['(Characters that do not show, or that turn text around, were left out.)'] : []),
  ].join('\n')
}

export const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export function readText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(block => (asRecord(block)['type'] === 'text' ? String(asRecord(block)['text'] ?? '') : '')).join('')
}

export const firstLine = (value: string): string => value.trim().split('\n', 1)[0] ?? ''

/**
 * Shortens without cutting a character in half, and drops what could steer a
 * screen: control codes, and the marks that turn text around. Everything an
 * agent wrote passes through here before it is shown.
 */
export function clip(value: string, most: number): string {
  const characters = Array.from(value.replace(UNSHOWABLE, ''))
  return characters.length <= most ? characters.join('') : `${characters.slice(0, most - 1).join('')}…`
}

// eslint-disable-next-line no-control-regex
const UNSHOWABLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/** Whether `clip` takes out more than the line endings Windows uses. */
export const hidesText = (value: string): boolean => value.replace(/\r/g, '').search(UNSHOWABLE) >= 0

export const money = (amount: number): string => `$${(amount / 100).toFixed(2)}`

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}
