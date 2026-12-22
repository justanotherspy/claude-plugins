/**
 * What stands for the engine, this computer and the Claude API beneath the mod:
 * a clock the test moves, a folder in memory, and the pretend cloud on the real
 * API's address, so a mission the mod sends for real is played too.
 */

import type { ModelForkResult, On, UiPane } from 'claude-code'
import { mock } from 'claude-code/testing'

import { openTrainingCloud, type Beat, type Leave, type TrainingCloud } from '../lib/training.ts'
import { fromBase64, toBase64, utf8 } from '../lib/wire.ts'

export const ROOT = '/work/project'
const NOTHING = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

export const PANE = {
  plugin: 'spymaster',
  component: 'Pane',
  requestId: 'spymaster',
  props: { title: 'Spymaster', isFocused: true, bodyColumns: 72, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

export const BAND = {
  plugin: 'spymaster',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 9 }, view: {} },
} as const

export type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

export type World = {
  clock: ReturnType<typeof mock.clock>
  cloud: TrainingCloud
  files: Map<string, string>
  store: Map<string, { value: unknown; version: number }>
  calls: Call[]
  /** Every `git` and `ant` command that ran. */
  ran: string[][]
  /** What a command answers, by its words. The first that matches answers. */
  commands: [RegExp, Partial<{ exitCode: number; stdout: string; stderr: string }>][]
  /** Has a look at things while a command runs. */
  during: ((line: string) => Promise<unknown>) | undefined
  focused: string[]
  notes: string[]
  toasts: string[]
  prompts: string[]
  /** Command names that another plugin holds. */
  taken: string[]
  statuses: (string | undefined)[]
  isPlaced: boolean
  isOpen: boolean
  /** The API answers every write with a failure. */
  isDown: boolean
  /** The API does what a write to an address with this end asks, and its answer is lost. */
  isLosing: string | undefined
  /** The folder this window is in. */
  root: string
  /** Where links lead: a path that is one, and the path it leads to. */
  links: Map<string, string>
  /** What Claude answers a fork with; nothing means there is no conversation yet. */
  fork: ((prompt: string) => string | Promise<string>) | undefined
  /** Lets time pass, a second at a time, as a session does. */
  pass: (seconds: number) => Promise<void>
}

export type Setting = { env?: Record<string, string>; story?: (leave: Leave) => Beat[] }

export function world(on: On, { env = { ANTHROPIC_API_KEY: 'test-key' }, story }: Setting = {}): World {
  const clock = mock.clock(on, { now: Date.parse('2026-01-01T09:00:00Z') })
  mock.env(on, env)
  const cloud = openTrainingCloud({ now: () => clock.now(), ...(story ? { story } : {}) })
  const it: World = {
    clock, cloud,
    files: new Map(), store: new Map(), calls: [], ran: [], commands: [], during: undefined,
    focused: [], notes: [], toasts: [], prompts: [], statuses: [], taken: [],
    isPlaced: true, isOpen: false, isDown: false, isLosing: undefined, root: ROOT, links: new Map(), fork: undefined,
    pass: async seconds => {
      for (let second = 0; second < seconds; second++) await clock.advance(1000)
    },
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: 'window-1' }))
  on('session.root', () => ({ value: it.root }))
  on('session.redact', (_, e) => ({ value: e.text.replaceAll('hunter2', '[redacted]') }))
  on('command.register', (_, e) => {
    if ([e.name, ...(e.aliases ?? [])].some(name => it.taken.includes(name))) throw new Error(`"/${e.name}" refused: a name is taken`)
    return { value: { command: e.name } }
  })

  on('ui.open', () => {
    it.isOpen = it.isPlaced
    return { value: it.isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'no-surface' } }
  })
  on('ui.close', () => ((it.isOpen = false), { value: undefined }))
  on('ui.panes', () => {
    const pane: UiPane = { id: 'spymaster', title: 'Spymaster', isShown: true, isFocused: true, isPlaced: true }
    return { value: it.isOpen ? [pane] : [] }
  })
  on('ui.focus', { plugin: '*' }, (_, e) => (it.focused.push(e.element ?? ''), {}))
  on('ui.notify', (_, e) => (it.notes.push(e.text), { value: { isSent: true, channel: 'terminal_bell' } }))
  on('ui.toast', (_, e) => (it.toasts.push(e.text), { value: undefined }))
  on('ui.status', (_, e) => (it.statuses.push(e.text), { value: undefined }))
  on('prompt.submit', (_, e) => (it.prompts.push(e.text), { text: e.text }))

  on('model.fork', async (_, e) => {
    const value: ModelForkResult = it.fork ? { isAnswered: true, text: await it.fork(e.prompt), usage: NOTHING } : { isAnswered: false, reason: 'nothing-to-fork' }
    return { value }
  })

  on('store.get', (_, e) => ({ value: it.store.get(e.key)?.value, version: it.store.get(e.key)?.version ?? 0 }))
  on('store.set', (_, e) => {
    const version = it.store.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    it.store.set(e.key, { value: JSON.parse(JSON.stringify(e.value)) as unknown, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } }
  })
  on('store.delete', (_, e) => (it.store.delete(e.key), { value: undefined }))
  on('store.keys', () => ({ value: [...it.store.keys()] }))

  const isFolder = (path: string) => path === ROOT || path === it.root || [...it.files.keys()].some(file => file.startsWith(`${path}/`))
  const need = (path: string): string => {
    const text = it.files.get(path)
    if (text === undefined) throw new Error(`ENOENT: ${path}`)
    return text
  }
  on('fs.exists', (_, e) => ({ value: it.files.has(e.path) || isFolder(e.path) }))
  on('fs.read', (_, e) => {
    const text = need(e.path)
    if (e.as !== 'bytes') return { value: text }
    const bytes = utf8(text).subarray(e.offset ?? 0, e.length === undefined ? undefined : (e.offset ?? 0) + e.length)
    return { value: { base64: toBase64(bytes) } }
  })
  const isThere = (path: string) => it.files.has(path) || it.links.has(path) || isFolder(path)
  on('fs.write', (_, e) => {
    if (e.ifVersion === undefined) return (it.files.set(e.path, e.text), { value: undefined })
    if (it.links.has(e.path)) throw new Error(`ELOOP: ${e.path}`)
    if (isThere(e.path)) return { value: { isSet: false, version: 1 } }
    it.files.set(e.path, e.text)
    return { value: { isSet: true, version: 1 } }
  })
  on('fs.remove', (_, e) => {
    if (!isThere(e.path)) throw new Error(`ENOENT: ${e.path}`)
    it.files.delete(e.path)
    it.links.delete(e.path)
    return { value: undefined }
  })
  on('fs.stat', (_, e) => {
    if (!isThere(e.path)) throw new Error(`ENOENT: ${e.path}`)
    return {
      value: {
        kind: it.files.has(e.path) ? 'file' : isFolder(e.path) ? 'dir' : 'other',
        size: utf8(it.files.get(e.path) ?? '').length, mtimeMs: 0, isLink: it.links.has(e.path), version: 1,
        ...(e.resolve ? { realPath: it.links.get(e.path) ?? e.path } : {}),
      },
    }
  })
  on('fs.list', (_, e) => {
    const names = [...it.files].filter(([path]) => path.startsWith(`${e.path}/`) && !path.slice(e.path.length + 1).includes('/'))
    return { value: names.map(([path, text]) => ({ name: path.slice(e.path.length + 1), kind: 'file' as const, size: text.length, mtimeMs: 0, isLink: false })) }
  })

  on('process.run', async (_, e) => {
    const argv = [...e.argv]
    it.ran.push(argv)
    const line = argv.join(' ')
    await it.during?.(line)
    const [, answer] = it.commands.find(([words]) => words.test(line)) ?? []
    if (!answer && argv[0] === 'ant') throw new Error('spawn ant ENOENT')
    const usual = / apply --numstat /.test(line) ? { stdout: '9\t0\tspymaster-training.txt\0' } : / rev-parse /.test(line) ? { exitCode: 128 } : / check-ignore /.test(line) ? { exitCode: 1 } : {}
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...usual, ...answer } }
  })

  on('http.fetch', async (_, { url, init }) => {
    const { method = 'GET', headers = {}, body } = init ?? {}
    it.calls.push({ url, method, headers: headers as Record<string, string>, body: typeof body === 'string' ? (JSON.parse(body) as unknown) : body })
    if (it.isDown && method === 'POST') return { value: { status: 500, ok: false, headers: {}, text: '' } }
    const isLost = method === 'POST' && it.isLosing !== undefined && url.endsWith(it.isLosing)
    const { status, text, base64 } = await cloud.wire({ url, method: method as 'GET', headers: headers as Record<string, string>, ...(body === undefined ? {} : { body: body as string }) })
    if (isLost) throw new Error('fetch failed')
    return { value: { status, ok: status < 300, headers: {}, text: base64 === undefined ? text : new TextDecoder().decode(fromBase64(base64)) } }
  })
  return it
}
