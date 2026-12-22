/**
 * The Managed Agents API as Spymaster uses it, over a transport the caller
 * passes in. The mod passes `$.http`, the station server passes `fetch`, and
 * the training mission passes a pretend cloud, so nothing here knows which one
 * it is talking to.
 *
 * Reference: https://platform.claude.com/docs/en/managed-agents/overview
 */

import type { MissionFile } from '../types/index.d.ts'
import { hideKeys, isPart } from './home.ts'

export const API_URL = 'https://api.anthropic.com'
export const API_VERSION = '2026-10-21'
export const API_BETA = 'managed-agents-2026-04-01'
/** Some routes, such as files, may want this one as well when the request is signed by a sign-in. */
const TOKEN_BETA = 'oauth-2025-04-20'

export type WireBody = string | { base64: string }

export type Method = 'GET' | 'POST' | 'DELETE'

export type WireRequest = {
  method: Method
  url: string
  headers: Record<string, string>
  body?: WireBody
  /** Ask for the response as bytes, in `base64`, rather than as text. */
  bytes?: boolean
}

export type WireResponse = { status: number; text: string; base64?: string }

export type Wire = (request: WireRequest) => Promise<WireResponse>

/** The header that signs a request: an API key or a sign-in token. */
export type Credential = { kind: 'key' | 'token'; value: string }

export type Money = { amount: string; currency: string }
export type Budget = { type: 'limit'; max_list_cost: Money }

export type AgentEvent = {
  id: string
  type: string
  processed_at?: string | null
  [field: string]: unknown
}

export type Session = {
  id: string
  title: string | null
  status: 'rescheduling' | 'running' | 'idle' | 'terminated'
  created_at: string
  archived_at?: string | null
  metadata: Record<string, string>
  agent: { id: string; name?: string; version?: number }
  budget: Budget | null
  usage?: { list_cost?: Money | null; active_seconds?: number }
  /** What it was given. A file here is the session's own copy, with an id of its own. */
  resources?: { type: string; file_id?: string }[]
}

export type Tool = { type: string; name?: string; [field: string]: unknown }

export type Agent = {
  id: string
  name: string
  description: string | null
  version: number
  archived_at?: string | null
  metadata: Record<string, string>
  model: string | { id: string }
  system: string | null
  tools: Tool[]
}

export type Environment = {
  id: string
  name: string
  archived_at?: string | null
  metadata?: Record<string, string>
}

export type CloudFile = MissionFile

export type AgentRef =
  | { type: 'agent'; id: string; version?: number }
  | { type: 'agent_with_overrides'; id: string; version?: number; tools?: Tool[]; system?: string }

export type NewAgent = {
  name: string
  description?: string
  model: string | { id: string; effort?: string }
  system: string
  tools: Tool[]
  mcp_servers?: { type: 'url'; name: string; url: string }[]
  metadata?: Record<string, string>
}

export type NewSession = {
  agent: AgentRef
  environment_id: string
  title: string
  metadata: Record<string, string>
  resources?: { type: 'file'; file_id: string; mount_path: string }[]
  initial_events: OutgoingEvent[]
  budget?: Budget
}

export type TextBlock = { type: 'text'; text: string }

export type OutgoingEvent =
  | { type: 'user.message'; content: TextBlock[] }
  | { type: 'user.interrupt' }
  | { type: 'user.tool_confirmation'; tool_use_id: string; result: 'allow' | 'deny'; deny_message?: string }
  | { type: 'user.custom_tool_result'; custom_tool_use_id: string; content: TextBlock[]; is_error?: boolean }
  | {
      type: 'user.define_outcome'
      description: string
      rubric: { type: 'text'; content: string }
      max_iterations?: number
    }

type Page<T> = { data: T[]; next_page?: string | null }

export class ApiError extends Error {
  readonly status: number
  readonly kind: string

  constructor(status: number, kind: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.kind = kind
  }
}

/** What went wrong, in words a person can act on. */
export function explain(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'The API refused the key or sign-in. Check it, then try again.'
    if (error.status === 403 && /network policy/i.test(error.message)) {
      return 'This Claude Code session runs in the cloud, where calls to Managed Agents are blocked. Use Spymaster in Claude Code on your own computer.'
    }
    if (error.status === 403) return `This key may not do that: ${error.message}`
    if (error.status === 429) return 'The API is rate limiting this organization. It should clear in a minute.'
    if (error.status >= 500) return `The API had a problem (${error.status}). Try again shortly.`
    return error.message
  }
  // What a network layer says of a bad request can quote the request.
  return hideKeys(error instanceof Error ? error.message : String(error))
}

export type ApiOptions = {
  wire: Wire
  credential: () => Promise<Credential>
  /** Waits between tries of a read. */
  sleep: (ms: number) => Promise<void>
  baseUrl?: string
}

export type Api = ReturnType<typeof connect>

const READ_TRIES = 3

export function connect({ wire, credential, sleep, baseUrl = API_URL }: ApiOptions) {
  async function call(method: Method, path: string, body?: WireBody, extra: Record<string, string> = {}, bytes = false) {
    const { kind, value } = await credential()
    if (!/^[\x21-\x7e]+$/.test(value)) throw new Error('The API key has a space, a line break or another stray character in it. Copy it again, on its own.')
    const request: WireRequest = {
      method,
      url: baseUrl + path,
      headers: {
        'anthropic-version': API_VERSION,
        'anthropic-beta': kind === 'key' ? API_BETA : `${API_BETA},${TOKEN_BETA}`,
        ...(kind === 'key' ? { 'x-api-key': value } : { authorization: `Bearer ${value}` }),
        ...extra,
      },
      ...(body === undefined ? {} : { body }),
      ...(bytes ? { bytes } : {}),
    }
    // A read is safe to repeat. A write is repeated only after a 429, which
    // means the API did nothing with it.
    for (let attempt = 1; ; attempt++) {
      let response: WireResponse | undefined
      let failure: unknown
      try {
        response = await wire(request)
      } catch (error) {
        failure = error
      }
      if (response && response.status >= 200 && response.status < 300) return response
      const isWorthRepeating = response
        ? response.status === 429 || (method === 'GET' && response.status >= 500)
        : method === 'GET'
      if (isWorthRepeating && attempt < READ_TRIES) {
        await sleep(attempt * 1500)
        continue
      }
      if (!response) throw failure
      throw readError(response)
    }
  }

  const get = async <T>(path: string): Promise<T> => JSON.parse((await call('GET', path)).text) as T
  const post = async <T>(path: string, body: unknown): Promise<T> =>
    JSON.parse((await call('POST', path, JSON.stringify(body), { 'content-type': 'application/json' })).text) as T

  async function all<T>(path: string, query: [string, string][], most = 500): Promise<T[]> {
    const found: T[] = []
    let page: string | null | undefined
    do {
      const pairs = page ? [...query, ['page', page] as [string, string]] : query
      const answer = await get<Page<T>>(path + toQuery(pairs))
      found.push(...answer.data)
      page = answer.next_page
    } while (page && found.length < most)
    return found
  }

  const session = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`

  return {
    agents: () => all<Agent>('/v1/agents', [['limit', '100']]),
    agent: (id: string) => get<Agent>(`/v1/agents/${encodeURIComponent(id)}`),
    createAgent: (agent: NewAgent) => post<Agent>('/v1/agents', agent),
    updateAgent: (id: string, version: number, change: Partial<NewAgent>) =>
      post<Agent>(`/v1/agents/${encodeURIComponent(id)}`, { version, ...change }),

    environments: () => all<Environment>('/v1/environments', [['limit', '100']]),
    createEnvironment: (environment: { name: string; config: unknown; metadata?: Record<string, string> }) =>
      post<Environment>('/v1/environments', environment),

    /** The newest sessions of the whole workspace: all of them since a time, or one page. */
    sessions: (since?: string) =>
      all<Session>(
        '/v1/sessions',
        [['limit', since ? '100' : '50'], ['order', 'desc'], ...(since ? [['created_at[gte]', since] as [string, string]] : [])],
        since ? 2_000 : 50,
      ),
    session: (id: string) => get<Session>(session(id)),
    createSession: (input: NewSession) => post<Session>('/v1/sessions', withoutKeys(input)),
    /** Deletes a session for good: its events, its container and its copy of the code. */
    deleteSession: async (id: string): Promise<void> => {
      await call('DELETE', session(id))
    },
    setBudget: (id: string, budget: Budget) => post<Session>(session(id), { budget }),

    /**
     * Every event at or after `since`, oldest first. The API keeps the whole
     * history, so reading from the last time seen and dropping the ids already
     * known misses nothing, whatever happened to the connection in between.
     */
    events: (id: string, since?: string) =>
      all<AgentEvent>(
        `${session(id)}/events`,
        [['order', 'asc'], ...(since ? [['created_at[gte]', since] as [string, string]] : [])],
        20_000,
      ),
    send: (id: string, events: OutgoingEvent[]) => post<unknown>(`${session(id)}/events`, { events: withoutKeys(events) }),

    /** Puts a file on the account, to be deleted by the API when its time is up. */
    upload: async (name: string, bytes: Uint8Array, type: string, keepDays: number): Promise<CloudFile> => {
      const boundary = `spymaster-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
      const safeName = name.replace(/[^\w.-]+/g, '_')
      const head = utf8(
        `--${boundary}\r\nContent-Disposition: form-data; name="expires_in_seconds"\r\n\r\n${keepDays * 86_400}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${type}\r\n\r\n`,
      )
      const body = join([head, bytes, utf8(`\r\n--${boundary}--\r\n`)])
      const answer = await call('POST', '/v1/files', { base64: toBase64(body) }, {
        'content-type': `multipart/form-data; boundary=${boundary}`,
      })
      return JSON.parse(answer.text) as CloudFile
    },
    deleteFile: async (id: string): Promise<void> => {
      await call('DELETE', `/v1/files/${encodeURIComponent(id)}`)
    },
    /** The files a session wrote. The list also has the ones it was given, such as the code, and offers those for download too. */
    outputs: async (id: string): Promise<CloudFile[]> => {
      const [files, { resources }] = await Promise.all([
        all<CloudFile>('/v1/files', [['scope_id', id], ['limit', '100']]),
        get<Session>(session(id)),
      ])
      const given = new Set(resources?.map(resource => resource.file_id))
      return files.filter(file => file.downloadable !== false && !given.has(file.id) && !isPart(file.filename))
    },
    download: async (id: string): Promise<Uint8Array> => {
      const answer = await call('GET', `/v1/files/${encodeURIComponent(id)}/content`, undefined, {}, true)
      return answer.base64 === undefined ? utf8(answer.text) : fromBase64(answer.base64)
    },
  }
}

function readError({ status, text }: WireResponse): ApiError {
  try {
    const body = JSON.parse(text) as { error?: { type?: string; message?: string } }
    return new ApiError(status, body.error?.type ?? 'unknown', body.error?.message ?? `The API answered ${status}.`)
  } catch {
    return new ApiError(status, 'unknown', `The API answered ${status}.`)
  }
}

const toQuery = (pairs: [string, string][]) =>
  pairs.length ? `?${pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')}` : ''

/** Blanks out keys in everything said to an agent, whoever wrote it. */
function withoutKeys<T>(value: T): T
function withoutKeys(value: unknown): unknown {
  if (typeof value === 'string') return hideKeys(value)
  if (Array.isArray(value)) return value.map(one => withoutKeys(one))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, withoutKeys(one)]))
}

export const text = (value: string): TextBlock[] => [{ type: 'text', text: value }]
export const dollars = (amount: number): Budget => ({
  type: 'limit',
  max_list_cost: { amount: String(Math.round(amount * 100)), currency: 'USD' },
})
export const cents = (money: Money | null | undefined): number => (money ? Number(money.amount) || 0 : 0)

export const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value)

export function join(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** The base address, moved only to this computer: a key must never follow a setting to another host. */
export function pickBaseUrl(override: string | undefined): string {
  if (!override) return API_URL
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.exec(override.replace(/\/$/, ''))
  return match ? match[0] : API_URL
}
