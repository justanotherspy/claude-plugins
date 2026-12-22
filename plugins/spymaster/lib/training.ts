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
  fromBase64, text, toBase64, utf8,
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

export type Pretend = Session & {
  events: AgentEvent[]
  script: Beat[]
  playedAt: number
  openAsk?: string
  spent: number
  outputs: string[]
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

  const play = (session: Pretend): void => {
    while (session.script.length && !session.openAsk) {
      const beat = session.script[0]!
      const at = session.playedAt + beat.after / speed
      if (at > now()) return
      session.script.shift()
      session.playedAt = at
      beat.effect?.()
      session.spent += beat.costs ?? 0
      const event = emit(session, at, beat.type, beat.fields)
      if (beat.costs) emit(session, at, 'session.usage', { usage: usage(session, at), budget: session.budget })
      if (beat.waits) {
        session.openAsk = event.id
        emit(session, at, 'session.status_idle', { stop_reason: { type: 'requires_action', event_ids: [event.id] }, stop_details: null })
      }
      session.status = beat.type === 'session.status_idle' || beat.waits ? 'idle' : 'running'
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
      if (event.type === 'user.message' && session.openAsk) return refuse(400, 'The session is waiting for an answer to a tool call.')
      emit(session, now(), event.type, event)
      session.playedAt = now()
      if (event.type === 'user.interrupt') {
        session.script = []
        delete session.openAsk
        session.status = 'idle'
        emit(session, now(), 'session.status_idle', { stop_reason: { type: 'end_turn' }, stop_details: null })
      } else if (event.type === 'user.message') {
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
      if (method === 'GET') return id ? found(agents.get(id)) : reply({ data: [...agents.values()], next_page: null })
      const known = id ? agents.get(id) : undefined
      if (id && !known) return missing()
      const change = input as NewAgent
      const agent: Agent = {
        ...(known ?? { id: nextId('agent'), description: null, metadata: {}, system: null, tools: [], version: 0 }),
        ...change,
        metadata: change.metadata ?? known?.metadata ?? {},
        model: typeof change.model === 'string' ? { id: change.model } : change.model ?? known!.model,
        version: (known?.version ?? 0) + 1,
      }
      agents.set(agent.id, agent)
      return reply(agent)
    }
    if (kind === 'environments') {
      if (method === 'GET') return reply({ data: environments, next_page: null })
      const environment = { ...(input as { name: string }), id: nextId('env') }
      environments.push(environment)
      return reply(environment)
    }
    if (kind === 'files') {
      if (method === 'POST') {
        const { name, bytes } = readUpload(body, headers['content-type'] ?? '')
        return reply(keep(name, bytes, 'application/octet-stream'))
      }
      if (part === 'content') {
        const file = files.get(id!)
        return file ? { status: 200, text: '', base64: toBase64(file.bytes) } : missing()
      }
      const scope = sessions.get(query['scope_id'] ?? '')
      if (scope) play(scope)
      return reply({ data: (scope?.outputs ?? []).map(file => strip(files.get(file)!)), next_page: null })
    }
    if (kind !== 'sessions') return missing()

    if (!id) {
      if (method === 'GET') {
        const recent = [...sessions.values()].reverse()
        recent.forEach(play)
        return reply({ data: recent.map(present), next_page: null })
      }
      const wanted = input as NewSession
      const at = now()
      const created: Pretend = {
        id: nextId('sesn'), title: wanted.title, status: 'running', created_at: stamp(at), archived_at: null,
        metadata: wanted.metadata, agent: { id: wanted.agent.id, name: agents.get(wanted.agent.id)?.name ?? 'agent', version: 1 },
        budget: wanted.budget ?? null, events: [], script: [], playedAt: at, spent: 0, outputs: [],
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
      return reply({ data: session.events.filter(event => !since || (event.processed_at ?? '') >= since), next_page: null })
    }
    if (method === 'POST') {
      const change = input as { budget?: Session['budget']; title?: string }
      Object.assign(session, change)
      emit(session, now(), 'session.updated', change)
    }
    return reply(present(session))
  }

  const present = ({ events: _events, script: _script, playedAt, openAsk: _ask, spent: _spent, outputs: _outputs, ...session }: Pretend): Session => ({
    ...session,
    usage: usage({ ...session, spent: _spent } as Pretend, playedAt),
  })

  return { wire, sessions, files, agents }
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
