/** This computer and the network, as the station server reaches them: Node's own `fetch`, `fs` and `child_process`. */

import { execFile } from 'node:child_process'
import { copyFile, lstat, mkdir, open, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { homeOf, ownerOf } from '../../lib/launch.ts'
import { readCap } from '../../lib/dossier.ts'
import type { Computer } from '../../lib/pack.ts'
import { fromBase64, pickBaseUrl, toBase64, type Credential, type Wire } from '../../lib/wire.ts'

export type Settings = {
  apiKey: string
  model: string
  /** The cap a mission starts with, and the most Claude may set by itself. */
  cap: number
  /** Whether the person sees a form before a mission is paid for. */
  confirms: boolean
  baseUrl: string
  root: string
  /** The hashes that stand for the person, and for them and the folder, on the account. */
  owner: string
  home: string
}

export async function readSettings(env: Record<string, string | undefined>, folder: string): Promise<Settings> {
  // An option nobody filled in arrives empty, or as the reference itself.
  const read = (name: string) => {
    const value = env[name]?.trim() ?? ''
    return value.startsWith('${') ? '' : value
  }
  const root = (read('CLAUDE_PROJECT_DIR') || folder).replace(/(?<=.)[\\/]+$/, '')
  const owner = await ownerOf(thisComputer)
  return {
    apiKey: read('SPYMASTER_OPTION_KEY') || read('SPYMASTER_API_KEY') || read('ANTHROPIC_API_KEY'),
    model: /^claude-[\w.-]+$/.test(read('SPYMASTER_OPTION_MODEL')) ? read('SPYMASTER_OPTION_MODEL') : 'claude-opus-5-6',
    cap: readCap(read('SPYMASTER_OPTION_CAP') || '5') ?? 5,
    confirms: read('SPYMASTER_OPTION_CONFIRM') !== 'false',
    baseUrl: pickBaseUrl(read('SPYMASTER_API_URL')),
    root,
    owner,
    home: homeOf(root, owner),
  }
}

export const overFetch: Wire = async ({ method, url, headers, body, bytes }) => {
  const response = await fetch(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : new Uint8Array(fromBase64(body.base64)) }),
    signal: AbortSignal.timeout(120_000),
    // A key goes to the address it was meant for, and nowhere that address points.
    redirect: 'error',
  })
  if (bytes && response.ok) return { status: response.status, text: '', base64: toBase64(new Uint8Array(await response.arrayBuffer())) }
  return { status: response.status, text: await response.text() }
}

export const HOW_TO_SIGN_IN =
  'Spymaster needs a Claude API sign-in. The person can run `ant auth login`, put a key in the plugin\'s options, or set SPYMASTER_API_KEY before starting Claude Code. A rehearsal works without one: send_mission with rehearsal set to true.'

export class SignInNeeded extends Error {
  constructor() {
    super(HOW_TO_SIGN_IN)
  }
}

const TOKEN_MS = 5 * 60_000

export function signIn(apiKey: string): () => Promise<Credential> {
  let token: { value: string; until: number } | undefined
  return async () => {
    if (apiKey) return { kind: 'key', value: apiKey }
    if (!token || token.until < Date.now()) {
      token = undefined
      const ran = await start(['ant', 'auth', 'print-credentials', '--access-token'], process.env, { timeoutMs: 20_000 }).catch(() => undefined)
      const value = ran?.exitCode === 0 ? ran.stdout.trim() : ''
      if (!value) throw new SignInNeeded()
      token = { value, until: Date.now() + TOKEN_MS }
    }
    return { kind: 'token', value: token.value }
  }
}

/** Git can run programs of a repository's choosing, and none of them needs a key. */
const run: Computer['run'] = (argv, more) =>
  start(argv, Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(SPYMASTER|ANTHROPIC)_/i.test(name))), more)

const start = (argv: string[], around: NodeJS.ProcessEnv, { env, stdin, timeoutMs = 30_000 }: Parameters<Computer['run']>[1] = {}): ReturnType<Computer['run']> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      argv[0]!,
      argv.slice(1),
      { env: { ...around, ...env }, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) resolve({ exitCode: 0, stdout, stderr })
        else if (typeof error.code === 'number') resolve({ exitCode: error.code, stdout, stderr })
        else reject(error)
      },
    )
    // A command that ends without reading its input is not a fault of its own.
    child.stdin?.on('error', () => {})
    child.stdin?.end(stdin ?? '')
  })

export const thisComputer: Computer = {
  run,
  exists: path => stat(path).then(() => true, () => false),
  copy: (from, to) => copyFile(from, to),
  write: async (path, contents) => {
    await mkdir(dirname(path), { recursive: true })
    await rm(path, { force: true })
    // Fails on anything that takes the name in between, a link too.
    await writeFile(path, contents, { flag: 'wx' })
  },
  size: async path => (await stat(path)).size,
  look: async path => {
    const at = await stat(path)
    return { realPath: await realpath(path), isFile: at.isFile(), size: at.size }
  },
  readPart: async (path, offset, length) => {
    const file = await open(path)
    try {
      const { buffer, bytesRead } = await file.read(new Uint8Array(length), 0, length, offset)
      return buffer.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  },
  list: async path => (await readdir(path, { withFileTypes: true })).map(entry => ({ name: entry.name, isFolder: entry.isDirectory() })),
  remove: async path => ((await lstat(path)).isDirectory() ? rmdir(path) : rm(path)),
}
