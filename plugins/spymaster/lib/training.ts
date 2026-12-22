/**
 * The training mission: a pretend cloud that answers the same requests as the
 * real one, so the whole plugin can be tried without a key or a cent. The
 * agent follows a script, but it stops for real answers, and the rest of
 * Spymaster cannot tell the difference. The tests run against it too.
 *
 * It keeps no timers. Each read plays the script forward to the clock's time.
 */

import { CODE_FOLDER, OUTPUTS, PATCH, REPORT } from './dossier.ts'
import { HOME_TOOLS } from './mission.ts'
import {
  cents, fromBase64, text, toBase64, utf8,
  type Agent, type AgentEvent, type CloudFile, type NewAgent, type NewSession, type OutgoingEvent, type Session, type Wire, type WireResponse,
} from './wire.ts'

export type Beat = {
  /** Milliseconds after the beat before it. */
  after: number
  type: string
  fields?: Record<string, unknown>
  /** Runs when the beat plays, such as leaving a file behind. */
  effect?: () => void
  costs?: number
  /** Stops the script here until this beat's event is answered. */
  waits?: boolean
}

export type Pretend = Omit<Session, 'resources'> & {
  events: AgentEvent[]
  script: Beat[]
  playedAt: number
  openAsk?: string
  /** It ran into its budget, and waits for a higher one. */
  isCapped?: boolean
  spent: number
  outputs: string[]
  /** Its own copies of the files it was given, under ids of their own. */
  resources: { type: 'file'; file_id: string; mount_path: string }[]
}

/** Leaves a file in the session's outputs, in place of one of the same name. */
export type Leave = (name: string, content: string) => void

export type TrainingOptions = {
  now: () => number
  speed?: number
  /** What the agent does, for a test that needs another story. */
  story?: (leave: Leave) => Beat[]
}

export type TrainingCloud = {
  wire: Wire
  sessions: Map<string, Pretend>
  files: Map<string, CloudFile & { bytes: Uint8Array }>
  agents: Map<string, Agent>
}

export function openTrainingCloud({ now, speed = 1, story = rehearsal }: TrainingOptions): TrainingCloud {
  const sessions = new Map<string, Pretend>()
  const files = new Map<string, CloudFile & { bytes: Uint8Array }>()
  const agents = new Map<string, Agent>()
  const environments: { id: string; name: string }[] = []
  let count = 0
  const nextId = (prefix: string) => `${prefix}_training${now().toString(36)}${(++count).toString(36).padStart(4, '0')}`
  const stamp = (at: number) => new Date(at).toISOString()

  const keep = (name: string, bytes: Uint8Array, type: string): CloudFile => {
    const file = { id: nextId('file'), filename: name, size_bytes: bytes.length, mime_type: type, downloadable: true, bytes }
    files.set(file.id, file)
    return file
  }

  const emit = (session: Pretend, at: number, type: string, fields: Record<string, unknown> = {}): AgentEvent => {
    const event = { id: nextId('sevt'), type, processed_at: stamp(at), ...fields }
    session.events.push(event)
    return event
  }

  /** Brings a session to rest. As in the real cloud, this is the only time its events say what it has cost. */
  const rest = (session: Pretend, at: number, why: Record<string, unknown>): void => {
    emit(session, at, 'session.usage', { usage: usage(session, at), budget: session.budget })
    emit(session, at, 'session.status_idle', { stop_reason: why, stop_details: null })
    session.status = 'idle'
  }

  const play = (session: Pretend): void => {
    while (session.script.length && !session.openAsk && !session.isCapped) {
      const beat = session.script[0]!
      const at = session.playedAt + beat.after / speed
      if (at > now()) return
      session.playedAt = at
      if (session.budget && session.spent >= cents(session.budget.max_list_cost)) {
        session.isCapped = true
        return rest(session, at, { type: 'budget_reached' })
      }
      session.script.shift()
      beat.effect?.()
      session.spent += beat.costs ?? 0
      if (beat.type === 'session.status_idle') {
        rest(session, at, (beat.fields?.['stop_reason'] as Record<string, unknown> | undefined) ?? { type: 'end_turn' })
        continue
      }
      const event = emit(session, at, beat.type, beat.fields)
      session.status = 'running'
      if (beat.waits) {
        session.openAsk = event.id
        rest(session, at, { type: 'requires_action', event_ids: [event.id] })
      }
    }
  }

  const usage = (session: Pretend, at: number) => ({
    list_cost: { amount: String(Math.round(session.spent)), currency: 'USD' },
    active_seconds: Math.round((at - Date.parse(session.created_at)) / 1000),
  })

  const receive = (session: Pretend, events: OutgoingEvent[]): WireResponse | undefined => {
    for (const event of events) {
      if (event.type === 'user.tool_confirmation' || event.type === 'user.custom_tool_result') {
        const id = event.type === 'user.tool_confirmation' ? event.tool_use_id : event.custom_tool_use_id
        if (session.openAsk !== id) return refuse(400, `No tool call ${id} is waiting for an answer.`)
        delete session.openAsk
        emit(session, now(), event.type, event)
        emit(session, now(), 'session.status_running')
        session.status = 'running'
        session.playedAt = now()
        if (event.type === 'user.tool_confirmation' && event.result === 'deny') session.script.unshift(...afterRefusal())
        continue
      }
      if (event.type === 'user.interrupt') {
        // Taken and ignored at the budget, and nothing to stop when it is at rest.
        if (session.isCapped || (session.status === 'idle' && !session.openAsk)) continue
        // The real one may come without an id too.
        emit(session, now(), event.type, { ...event, id: '' })
        session.playedAt = now()
        session.script = []
        delete session.openAsk
        rest(session, now(), { type: 'end_turn' })
        continue
      }
      if (session.openAsk) return refuse(400, 'The session is waiting for an answer to a tool call.')
      if (session.isCapped) return refuse(400, 'The session has reached its budget. Raise or remove the budget to continue.')
      emit(session, now(), event.type, event)
      session.playedAt = now()
      if (event.type === 'user.message') {
        session.script.push(...afterMessage())
      }
    }
    return undefined
  }

  const wire: Wire = async ({ method, url, headers, body }) => {
    const { path, query } = splitUrl(url)
    const input = typeof body === 'string' ? (JSON.parse(body) as unknown) : undefined
    const [, , kind, id, part] = path.split('/')
    const session = id === undefined ? undefined : sessions.get(id)

    if (kind === 'agents') {
      if (method === 'GET') return id ? found(agents.get(id)) : page([...agents.values()], query)
      const known = id ? agents.get(id) : undefined
      if (id && !known) return missing()
      const { version, ...change } = input as NewAgent & { version?: number }
      if (known && version !== known.version) return refuse(409, `The agent is at version ${known.version} by now.`)
      if ((change.description?.length ?? 0) > MOST_DESCRIPTION) return refuse(400, `description: at most ${MOST_DESCRIPTION} characters.`)
      if (Object.keys(change.metadata ?? {}).length > MOST_METADATA) return refuse(400, `metadata: at most ${MOST_METADATA} pairs.`)
      const agent: Agent = {
        ...(known ?? { id: nextId('agent'), description: null, metadata: {}, system: null, tools: [], version: 0 }),
        ...change,
        metadata: change.metadata ?? known?.metadata ?? {},
        model: withEffort(change.model, known?.model),
        version: (known?.version ?? 0) + 1,
      }
      agents.set(agent.id, agent)
      return reply(agent)
    }
    if (kind === 'environments') {
      if (method === 'GET') return page(environments, query)
      const environment = { ...(input as { name: string }), id: nextId('env') }
      environments.push(environment)
      return reply(environment)
    }
    if (kind === 'files') {
      if (method === 'POST') {
        const { name, bytes } = readUpload(body, headers['content-type'] ?? '')
        return reply(keep(name, bytes, 'application/octet-stream'))
      }
      if (method === 'DELETE') return files.delete(id!) ? reply({ id, type: 'file_deleted' }) : missing()
      if (part === 'content') {
        const file = files.get(id!)
        return file ? { status: 200, text: '', base64: toBase64(file.bytes) } : missing()
      }
      const scope = sessions.get(query['scope_id'] ?? '')
      if (scope) play(scope)
      // The real cloud lists what a session was given along with what it wrote, and offers both for download.
      const listed = scope ? [...scope.resources.map(resource => resource.file_id), ...scope.outputs] : []
      return page(listed.map(file => strip(files.get(file)!)), query)
    }
    if (kind !== 'sessions') return missing()

    if (!id) {
      if (method === 'GET') {
        const since = query['created_at[gte]']
        const recent = [...sessions.values()].reverse().filter(one => !since || one.created_at >= since)
        recent.forEach(play)
        return page(recent.map(present), query)
      }
      const wanted = input as NewSession
      if (Object.keys(wanted.metadata).length > MOST_METADATA) return refuse(400, `metadata: at most ${MOST_METADATA} pairs.`)
      const at = now()
      const given = wanted.resources ?? []
      if (given.some(resource => !files.has(resource.file_id))) return refuse(400, 'resources: a file was not found.')
      const created: Pretend = {
        id: nextId('sesn'), title: wanted.title, status: 'running', created_at: stamp(at), archived_at: null,
        metadata: wanted.metadata, agent: { id: wanted.agent.id, name: agents.get(wanted.agent.id)?.name ?? 'agent', version: 1 },
        budget: wanted.budget ?? null, events: [], script: [], playedAt: at, spent: 0, outputs: [],
        resources: given.map(resource => {
          const { filename, bytes, mime_type } = files.get(resource.file_id)!
          return { ...resource, file_id: keep(filename, bytes, mime_type).id }
        }),
      }
      created.script = story((name, content) => {
        created.outputs = created.outputs.filter(id => files.get(id)?.filename !== name)
        created.outputs.push(keep(name, utf8(content), 'text/plain').id)
      })
      sessions.set(created.id, created)
      for (const event of wanted.initial_events) emit(created, at, event.type, event)
      emit(created, at, 'session.status_running')
      return reply(present(created))
    }
    if (!session) return missing()
    play(session)
    if (part === 'events') {
      if (method === 'POST') {
        const refusal = receive(session, (input as { events: OutgoingEvent[] }).events)
        play(session)
        return refusal ?? reply({ data: [] })
      }
      const since = query['created_at[gte]']
      return page(session.events.filter(event => !since || (event.processed_at ?? '') >= since), query)
    }
    if (method === 'DELETE') {
      if (session.status === 'running') return refuse(400, 'A session cannot be deleted while it is running.')
      for (const file of [...session.outputs, ...session.resources.map(resource => resource.file_id)]) files.delete(file)
      sessions.delete(session.id)
      return reply({ id: session.id, type: 'session_deleted' })
    }
    if (method === 'POST') {
      const change = input as { budget?: Session['budget']; title?: string }
      if (change.budget !== undefined && !session.budget) return refuse(400, 'A session made without a budget cannot be given one.')
      if (change.budget && cents(change.budget.max_list_cost) <= session.spent) {
        return refuse(400, 'budget: must be greater than what the session has already cost.')
      }
      Object.assign(session, change)
      emit(session, now(), 'session.updated', change)
      if (change.budget !== undefined && session.isCapped) {
        delete session.isCapped
        session.playedAt = now()
        session.status = 'running'
        emit(session, now(), 'session.status_running')
      }
    }
    return reply(present(session))
  }

  const present = ({ events: _events, script: _script, playedAt, openAsk: _ask, isCapped: _capped, spent: _spent, outputs: _outputs, ...session }: Pretend): Session => ({
    ...session,
    usage: usage({ ...session, spent: _spent } as Pretend, playedAt),
  })

  return { wire, sessions, files, agents }
}

const MOST_DESCRIPTION = 2048
const MOST_METADATA = 16

/** A model without an effort keeps the one the agent has, as long as the model is the same. */
function withEffort(wanted: NewAgent['model'] | undefined, known: Agent['model'] | undefined): { id: string } {
  const before = typeof known === 'string' ? { id: known } : known
  if (wanted === undefined) return before!
  const next = typeof wanted === 'string' ? { id: wanted } : wanted
  return before?.id === next.id ? { ...before, ...next } : next
}

/** One page of a list. The mark of the next one is where it starts. */
function page(list: unknown[], query: Record<string, string>): WireResponse {
  const start = Number(query['page'] ?? 0)
  const end = start + Number(query['limit'] ?? 100)
  return reply({ data: list.slice(start, end), next_page: end < list.length ? String(end) : null })
}

const strip = ({ bytes: _bytes, ...file }: CloudFile & { bytes: Uint8Array }): CloudFile => file
const reply = (value: unknown): WireResponse => ({ status: 200, text: JSON.stringify(value) })
const refuse = (status: number, message: string): WireResponse => ({
  status,
  text: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }),
})
const missing = (): WireResponse => refuse(404, 'Not found.')
const found = (value: unknown): WireResponse => (value === undefined ? missing() : reply(value))

function splitUrl(url: string): { path: string; query: Record<string, string> } {
  const [path = '', search = ''] = url.replace(/^https?:\/\/[^/]+/, '').split('?')
  const query = Object.fromEntries(
    search.split('&').filter(Boolean).map(pair => pair.split('=').map(decodeURIComponent) as [string, string]),
  )
  return { path, query }
}

/** Takes the file out of a form. It is the last field, so its text runs to the closing boundary. */
function readUpload(body: unknown, type: string): { name: string; bytes: Uint8Array } {
  const bytes = fromBase64((body as { base64: string }).base64)
  const boundary = /boundary=(\S+)/.exec(type)?.[1] ?? ''
  const opening = new TextDecoder().decode(bytes.subarray(0, 2000))
  const head = opening.slice(0, opening.indexOf('\r\n\r\n', opening.indexOf('filename=')) + 4)
  return {
    name: /filename="([^"]*)"/.exec(head)?.[1] ?? 'file',
    bytes: bytes.slice(utf8(head).length, bytes.length - boundary.length - 8),
  }
}

/** The files a training mission brings home. The patch adds one harmless file. */
export const CERTIFICATE = `SPYMASTER TRAINING SCHOOL

This certifies that one agent left home, asked a sensible
question, waited for permission, had its work marked by a
stranger, and came back with something to show for it.

You can delete this file.
`

const patch = `diff --git a/spymaster-training.txt b/spymaster-training.txt
new file mode 100644
--- /dev/null
+++ b/spymaster-training.txt
@@ -0,0 +1,${CERTIFICATE.trimEnd().split('\n').length} @@
${CERTIFICATE.trimEnd().split('\n').map(line => `+${line}`).join('\n')}
`

const report = (round: number): string => `# Training report

This mission was a rehearsal. No cloud was involved and nothing was charged.

- Asked the session that sent me one question, and used the answer.
- Asked for permission before running a command that reaches the network.
- Wrote \`spymaster-training.txt\`, which \`${PATCH}\` adds to your project.
${round > 1 ? '- Fixed what the grader found in the first round: this report did not say how the work was checked.\n' : ''}
How it was checked: ${round > 1 ? '`cat spymaster-training.txt` prints the certificate.' : '(missing)'}
`

export const useTool = (after: number, name: string, input: Record<string, unknown>, more: Partial<Beat> = {}): Beat => ({
  after,
  type: 'agent.tool_use',
  ...more,
  fields: { name, input, evaluated_permission: 'allow', ...more.fields },
})
export const speak = (after: number, words: string, costs = 2): Beat => ({ after, type: 'agent.message', fields: { content: text(words) }, costs })

function rehearsal(leave: Leave): Beat[] {
  return [
    speak(1800, 'I have the brief. I will look around first.'),
    useTool(1600, 'bash', { command: `cd ${CODE_FOLDER} && ls` }),
    useTool(1900, 'grep', { pattern: 'test' }),
    useTool(1700, 'read', { file_path: `${CODE_FOLDER}/README.md` }, { costs: 3 }),
    {
      after: 2400,
      type: 'agent.custom_tool_use',
      fields: {
        name: HOME_TOOLS.askSession,
        input: { question: 'What is this project, and which command runs its tests? The brief does not say.' },
        evaluated_permission: 'allow',
      },
      waits: true,
    },
    speak(2200, 'That helps. I will write the file, then check it.', 4),
    useTool(1800, 'write', { file_path: `${CODE_FOLDER}/spymaster-training.txt` }),
    useTool(2200, 'bash', { command: 'curl -sI https://example.com' }, { fields: { evaluated_permission: 'ask' }, waits: true }),
    speak(1900, 'Done with that. I will write up the work.', 3),
    useTool(1500, 'write', { file_path: `${OUTPUTS}/${REPORT}` }, {
      effect: () => {
        leave(PATCH, patch)
        leave(REPORT, report(1))
      },
    }),
    { after: 1700, type: 'span.outcome_evaluation_start', fields: { iteration: 0, outcome_id: 'outc_training' } },
    {
      after: 3600,
      type: 'span.outcome_evaluation_end',
      fields: { iteration: 0, outcome_id: 'outc_training', result: 'needs_revision', explanation: 'The report does not say how the work was checked.' },
      costs: 5,
    },
    speak(2000, 'Fair. I left out how I checked it.'),
    useTool(1600, 'bash', { command: 'cat spymaster-training.txt' }),
    useTool(1500, 'edit', { file_path: `${OUTPUTS}/${REPORT}` }, {
      effect: () => {
        leave(PATCH, patch)
        leave(REPORT, report(2))
      },
    }),
    { after: 1500, type: 'span.outcome_evaluation_start', fields: { iteration: 1, outcome_id: 'outc_training' } },
    {
      after: 3200,
      type: 'span.outcome_evaluation_end',
      fields: { iteration: 1, outcome_id: 'outc_training', result: 'satisfied', explanation: 'The file exists, the patch adds it, and the report says how it was checked.' },
      costs: 5,
    },
    speak(1400, 'The training file is ready. The patch adds it to your project, and the report says what I did and how I checked it.'),
    { after: 600, type: 'session.status_idle', fields: { stop_reason: { type: 'end_turn' }, stop_details: null } },
  ]
}

const afterRefusal = (): Beat[] => [speak(1200, 'Understood. I will carry on without it.')]

const afterMessage = (): Beat[] => [
  { after: 400, type: 'session.status_running' },
  speak(2200, 'Got it. This is only a rehearsal, so that is all I can do here. A real agent would carry on from your message.'),
  { after: 500, type: 'session.status_idle', fields: { stop_reason: { type: 'end_turn' }, stop_details: null } },
]

/** What a training mission is sent with. */
export const TRAINING = {
  title: 'Training mission',
  brief:
    'A rehearsal. Look around the project, ask home one question, ask permission for one command, and bring back a certificate as a one-file patch.',
  checks: ['The patch adds spymaster-training.txt and touches nothing else.', 'The report says what was done and how it was checked.'],
  cap: 1,
}
