/**
 * The mod's reach: the Managed Agents API over `$.http`, and this computer over
 * `$.fs` and `$.process`. A training mission gets a pretend cloud instead, and
 * nothing past this file can tell which one it has.
 */

import type { EngineInterface } from 'claude-code'

import type { Computer } from '../lib/pack.ts'
import { openTrainingCloud } from '../lib/training.ts'
import { connect, fromBase64, join, pickBaseUrl, toBase64, type Api, type Credential, type WireRequest, type WireResponse } from '../lib/wire.ts'

export type Engine = EngineInterface

/** What a person chose in the plugin's options. */
export const settings = { apiKey: '', model: 'claude-opus-5-6', cap: 5, answersFreely: false }

const TOKEN_MS = 5 * 60_000
let token: { value: string; until: number } | undefined

export const HOW_TO_SIGN_IN =
  'Spymaster needs a Claude API sign-in to reach the cloud. Run `ant auth login`, or set SPYMASTER_API_KEY before you start Claude Code, or put a key in the plugin\'s options. `/spymaster demo` works without one.'

export class SignInNeeded extends Error {
  constructor() {
    super(HOW_TO_SIGN_IN)
  }
}

async function credential($: Engine): Promise<Credential> {
  const key = (settings.apiKey || (await $.env.get('SPYMASTER_API_KEY')) || (await $.env.get('ANTHROPIC_API_KEY')))?.trim()
  if (key) return { kind: 'key', value: key }
  const at = await $.clock.now()
  if (token && token.until > at) return { kind: 'token', value: token.value }
  try {
    const ran = await $.process.run(['ant', 'auth', 'print-credentials', '--access-token'], { timeoutMs: 20_000 })
    const value = ran.stdout.trim()
    if (ran.exitCode === 0 && value) {
      token = { value, until: at + TOKEN_MS }
      return { kind: 'token', value }
    }
  } catch {
    // The `ant` command is not installed.
  }
  throw new SignInNeeded()
}

async function overHttp($: Engine, { method, url, headers, body, bytes }: WireRequest): Promise<WireResponse> {
  const init = { method, headers, ...(body === undefined ? {} : { body }), timeoutMs: 120_000 }
  if (!bytes) {
    const { status, text } = await $.http.fetch(url, init)
    if (status === 401) token = undefined
    return { status, text }
  }
  // Only the stream hands over a body that is not text.
  const pieces: Uint8Array[] = []
  const stream = $.http.stream(url, init, { as: 'bytes' })
  for await (const piece of stream) if (piece.base64 !== undefined) pieces.push(fromBase64(piece.base64))
  const { status } = await stream.result
  const whole = join(pieces)
  return { status, text: status < 300 ? '' : new TextDecoder().decode(whole), base64: toBase64(whole) }
}

let clock = 0
/** The pretend cloud. It starts over when the mod reloads, and its missions with it. */
export const training = openTrainingCloud({ now: () => clock })

async function overTraining($: Engine, request: WireRequest): Promise<WireResponse> {
  clock = await $.clock.now()
  return training.wire(request)
}

export async function cloud($: Engine, isTraining = false): Promise<Api> {
  const sleep = (ms: number) => $.clock.sleep(ms)
  if (isTraining) return connect({ wire: request => overTraining($, request), credential: async () => ({ kind: 'key', value: 'training' }), sleep })
  return connect({
    wire: request => overHttp($, request),
    credential: () => credential($),
    sleep,
    baseUrl: pickBaseUrl(await $.env.get('SPYMASTER_API_URL')),
  })
}

export function thisComputer($: Engine): Computer {
  return {
    run: (argv, more) => $.process.run(argv, more),
    exists: path => $.fs.exists(path),
    copy: (from, to) => $.fs.copy(from, to),
    write: async (path, contents) => {
      // What has the name goes first, so that a link there is replaced and never written through.
      const isThere = await $.fs.stat(path).then(() => true, () => false)
      if (isThere) await $.fs.remove(path)
      const { isSet } = await $.fs.write(path, typeof contents === 'string' ? contents : { base64: toBase64(contents) }, { ifVersion: 0 })
      if (!isSet) throw new Error(`Something else wrote ${path} at the same moment. Try again.`)
    },
    size: async path => (await $.fs.stat(path)).size,
    look: async path => {
      const { realPath, kind, size } = await $.fs.stat(path, { resolve: true })
      return { realPath: realPath ?? path, isFile: kind === 'file', size }
    },
    readPart: async (path, offset, length) => fromBase64((await $.fs.read(path, { as: 'bytes', offset, length })).base64),
    list: async path => (await $.fs.list(path)).map(({ name, kind }) => ({ name, isFolder: kind === 'dir' })),
    remove: path => $.fs.remove(path),
  }
}
