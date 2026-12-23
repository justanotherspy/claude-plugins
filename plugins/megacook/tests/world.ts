/**
 * What stands for the engine and this computer beneath the mod: a clock the
 * test moves, folders in memory, agents that do what the test says, and as much
 * of git as the kitchen asks for. The real git is held to the same calls in
 * `../checks/git.bun.ts`.
 */

import type { AgentInfo, On, UiPane } from 'claude-code'
import { mock } from 'claude-code/testing'

export const ROOT = '/work/project'
export const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR42mP4z8CAFTEMRQkAbNcv0fj2gwMAAAAASUVORK5CYII='

export const PANE = {
  plugin: 'megacook',
  component: 'Pane',
  requestId: 'megacook',
  props: { title: 'Megacook', isFocused: true, bodyColumns: 72, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

export const BAND = {
  plugin: 'megacook',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 9 }, view: {} },
} as const

type Answer = Partial<{ exitCode: number; stdout: string; stderr: string }>
type Files = Record<string, string>
export type Ran = { argv: string[]; cwd: string; env: Record<string, string>; sandbox: boolean }

export type World = {
  clock: ReturnType<typeof mock.clock>
  /** Every file on this computer: a path and what is in it. */
  files: Map<string, string>
  /** What the ticket's commands do, by their words. */
  commands: Record<string, (at: { cwd: string; env: Record<string, string> }) => Answer | void>
  /** Every command that is not git's. */
  ran: Ran[]
  git: { isRepo: boolean; version: string; ignores: string[]; loose: string; refs: Map<string, string>; worktrees: Map<string, string> }
  agents: AgentInfo[]
  spawned: { agentId: string; prompt: string; cwd: string }[]
  sent: { agentId: string; text: string }[]
  stopped: string[]
  registered: Record<string, unknown>[]
  settings: Record<string, unknown>
  /** Command names that another plugin holds. */
  taken: string[]
  /** No agent hears what is sent to it any more. */
  isDeaf: boolean
  isPlaced: boolean
  isOpen: boolean
  focused: string[]
  notes: string[]
  toasts: string[]
  prompts: { text: string }[]
  /** Lets time pass, a second at a time, as a session does. */
  pass: (seconds: number) => Promise<void>
  /** What is in a folder, without what git leaves out. */
  look: (folder: string) => Files
  /** The folder a cook works in, by its name on the wall. */
  copy: (name: string) => string
  agent: (id: string) => AgentInfo
}

export function world(on: On, { env = { HOME: '/home/dana' } }: { env?: Record<string, string> } = {}): World {
  const clock = mock.clock(on, { now: Date.parse('2026-01-01T09:00:00Z') })
  mock.env(on, env)
  const it: World = {
    clock,
    files: new Map([[`${ROOT}/index.html`, 'hello\n'], [`${ROOT}/src/car.js`, 'drive()\n']]),
    commands: {}, ran: [],
    git: { isRepo: true, version: 'git version 2.51.0', ignores: [], loose: '0 0', refs: new Map(), worktrees: new Map() },
    agents: [], spawned: [], sent: [], stopped: [], registered: [], settings: {}, taken: [],
    isDeaf: false, isPlaced: true, isOpen: false, focused: [], notes: [], toasts: [], prompts: [],
    pass: async seconds => {
      for (let second = 0; second < seconds; second++) await clock.advance(1000)
    },
    look: folder => Object.fromEntries([...it.files].flatMap(([path, text]) => {
      const inside = path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : ''
      return inside && !/^\.git\/|^\.megacook\/|^\.claude\/worktrees\//.test(inside) && !it.git.ignores.some(name => inside.startsWith(name)) ? [[inside, text]] : []
    }).sort(([one], [other]) => (one! < other! ? -1 : 1))),
    copy: name => {
      const path = [...it.git.worktrees.keys()].find(one => one.endsWith(`-${name.toLowerCase()}`))
      if (!path) throw new Error(`${name} has no copy`)
      return path
    },
    agent: id => {
      const one = it.agents.find(agent => agent.id === id)
      if (!one) throw new Error(`There is no agent ${id}`)
      return one
    },
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: (e as { answer?: string }).answer ?? '' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.root', () => ({ value: ROOT }))
  on('settings.read', () => ({ value: it.settings }))
  on('command.register', (_, e) => {
    if ([e.name, ...(e.aliases ?? [])].some(name => it.taken.includes(name))) throw new Error(`"/${e.name}" refused: a name is taken`)
    return { value: { command: e.name } }
  })
  on('tool.register', (_, e) => (it.registered.push({ ...e }), { value: { tool: `mcp__megacook__${e.name}` } }))
  on('agent.register', (_, e) => (it.registered.push({ ...e }), { value: { agent: `megacook:${e.name}` } }))

  on('ui.open', () => {
    it.isOpen = it.isPlaced
    return { value: it.isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'no-surface' } }
  })
  on('ui.close', () => ((it.isOpen = false), { value: undefined }))
  on('ui.panes', () => {
    const pane: UiPane = { id: 'megacook', title: 'Megacook', isShown: true, isFocused: true, isPlaced: true }
    return { value: it.isOpen ? [pane] : [] }
  })
  on('ui.focus', { plugin: '*' }, (_, e) => (it.focused.push(e.element ?? ''), {}))
  on('ui.notify', (_, e) => (it.notes.push(e.text), { value: { isSent: true, channel: 'terminal_bell' } }))
  on('ui.toast', (_, e) => (it.toasts.push(e.text), { value: undefined }))
  on('prompt.submit', (_, e) => (it.prompts.push({ text: e.text }), { text: e.text }))

  // ------------------------------------------------------------------ agents

  on('agent.limits', () => ({ value: { isBackgroundEnabled: true } as never }))
  on('agent.list', () => ({ value: it.agents }))
  on('agent.spawn', (_, e) => {
    const agentId = `agent-${it.agents.length + 1}`
    const { subagent_type: type, cwd = '' } = e as unknown as { subagent_type: string; cwd?: string }
    it.agents.push({ id: agentId, type, label: e.description, taskStatus: 'running', cost: { usd: 0 }, cwd } as unknown as AgentInfo)
    it.spawned.push({ agentId, prompt: e.prompt, cwd })
    // The engine takes no agent id from anyone else, so the mod finds this one in the list.
    return { model: 'claude' }
  })
  on('session.send', (_, e) => {
    const agentId = e.to
    if (it.isDeaf) return { isDelivered: false, reason: 'gone' } as never
    it.sent.push({ agentId, text: e.text })
    Object.assign(it.agent(agentId), { taskStatus: 'running' })
    return { isDelivered: true } as never
  })
  on('tool.call', { tool: 'TaskStop' }, (_, e) => {
    const id = String((e as { task_id?: unknown }).task_id)
    it.stopped.push(id)
    Object.assign(it.agent(id), { taskStatus: 'killed' })
    return { result: {} } as never
  })

  // ------------------------------------------------------------------- files

  const isFolder = (path: string) => path === ROOT || it.git.worktrees.has(path) || [...it.files.keys()].some(file => file.startsWith(`${path}/`))
  const need = (path: string): string => {
    const text = it.files.get(path)
    if (text === undefined) throw new Error(`ENOENT: ${path}`)
    return text
  }
  on('fs.exists', (_, e) => ({ value: it.files.has(e.path) || isFolder(e.path) }))
  on('fs.read', (_, e) => ({ value: e.as === 'bytes' ? { base64: need(e.path) } : need(e.path) }))
  on('fs.write', (_, e) => (it.files.set(e.path, e.text), { value: undefined }))
  on('fs.remove', (_, e) => (need(e.path), it.files.delete(e.path), { value: undefined }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: need(e.path).length, mtimeMs: 0, isLink: false, version: 1 } }))

  // --------------------------------------------------------------------- git

  const ids = new Map<string, string>()
  const values: string[] = []
  const idOf = (text: string): string => {
    if (!ids.has(text)) {
      ids.set(text, (ids.size + 1).toString(16).padStart(40, '0'))
      values.push(text)
    }
    return ids.get(text)!
  }
  const valueOf = (id: string): string => values[Number.parseInt(id, 16) - 1]!
  const treeId = (files: Files): string => idOf(`tree ${JSON.stringify(files)}`)
  const inTree = (id: string): Files => JSON.parse(valueOf(id).slice(5)) as Files
  type Commit = { tree: string; parent?: string; message: string }
  const commitOf = (id: string): Commit => JSON.parse(valueOf(id).slice(7)) as Commit
  /** The files of a tree or of a commit. */
  const filesOf = (id: string): Files => (valueOf(id).startsWith('tree ') ? inTree(id) : inTree(commitOf(id).tree))
  const indexes = new Map<string, Files>()
  const fill = (folder: string, files: Files) => {
    for (const path of Object.keys(it.look(folder))) it.files.delete(`${folder}/${path}`)
    for (const [path, text] of Object.entries(files)) it.files.set(`${folder}/${path}`, text)
  }
  const between = (from: string, to: string) => {
    const [one, other] = [filesOf(from), filesOf(to)]
    return [...new Set([...Object.keys(one), ...Object.keys(other)])].sort().filter(path => one[path] !== other[path]).map(path => ({ path, was: one[path], now: other[path] }))
  }
  const linesIn = (text: string | undefined) => (text ? text.trimEnd().split('\n').length : 0)

  const git = (args: string[], dir: string, env: Record<string, string>, stdin = ''): Answer => {
    const at = args.findIndex(word => ['rev-parse', 'init', 'check-ignore', 'add', 'write-tree', 'ls-files', 'update-index', 'commit-tree', 'update-ref', 'diff-tree', 'diff', 'apply', 'merge-tree', 'read-tree', 'checkout', 'worktree', 'ls-tree', 'grep', 'for-each-ref'].includes(word))
    const verb = args[at]
    const rest = args.slice(at + 1)
    const index = env.GIT_INDEX_FILE ?? ''
    switch (verb) {
      case 'rev-parse':
        if (rest.includes('--git-path')) return { stdout: `${dir}/.git/index\n` }
        if (rest.at(-1)!.endsWith('^{tree}')) return { stdout: `${commitOf(rest.at(-1)!.slice(0, -7)).tree}\n` }
        return it.git.isRepo ? { stdout: `${ROOT}/.git\n${ROOT}\n\n` } : { exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }
      case 'init':
        it.git.isRepo = true
        return {}
      case 'check-ignore':
        return { exitCode: 1 }
      case 'add':
        indexes.set(index, it.look(dir))
        return {}
      case 'write-tree':
        return { stdout: `${treeId(indexes.get(index)!)}\n` }
      case 'ls-files':
        return { stdout: Object.entries(indexes.get(index)!).filter(([path]) => rest.includes(path)).map(([path, text]) => `100644 ${idOf(text)} 0\t${path}\0`).join('') }
      case 'update-index': {
        const files = { ...indexes.get(index) }
        for (const line of stdin.split('\0').filter(Boolean)) {
          const [, mode, id, path] = /^(\d+) (\w+)\t(.*)$/.exec(line)!
          if (mode === '0') delete files[path!]
          else files[path!] = valueOf(id!)
        }
        indexes.set(index, files)
        return {}
      }
      case 'commit-tree': {
        const parent = rest.includes('-p') ? rest[rest.indexOf('-p') + 1] : undefined
        return { stdout: `${idOf(`commit ${JSON.stringify({ tree: rest[0], ...(parent ? { parent } : {}), message: rest.at(-1) })}`)}\n` }
      }
      case 'update-ref':
        if (rest[0] === '--stdin') for (const line of stdin.trim().split('\n')) it.git.refs.delete(line.replace('delete ', ''))
        else if (rest[0] !== '--no-deref') it.git.refs.set(rest[0]!, rest[1]!)
        return {}
      case 'diff-tree': {
        const entry = (text: string | undefined) => (text === undefined ? ['000000', '0'.repeat(40)] : ['100644', idOf(text)])
        return { stdout: between(rest.at(-2)!, rest.at(-1)!).map(({ path, was, now }) => `:${entry(was)[0]} ${entry(now)[0]} ${entry(was)[1]} ${entry(now)[1]} M\0${path}\0`).join('') }
      }
      case 'diff': {
        const [from, to] = [rest.at(-2)!, rest.at(-1)!]
        const file = rest.find(word => word.startsWith('--output='))?.slice(9)
        if (file) it.files.set(file, JSON.stringify(between(from, to)))
        return file ? {} : { stdout: between(from, to).map(({ path, was, now }) => `${linesIn(now)}\t${linesIn(was)}\t${path}\0`).join('') }
      }
      case 'apply': {
        const list = JSON.parse(it.files.get(rest.at(-1)!)!) as { path: string; was?: string; now?: string }[]
        const steps = rest.includes('-R') ? list.map(({ path, was, now }) => ({ path, was: now, now: was })) : list
        if (rest.includes('--cached')) {
          const files = { ...indexes.get(index) }
          if (steps.some(({ path, was }) => files[path] !== was)) return { exitCode: 1, stderr: 'error: patch does not apply' }
          for (const { path, now } of steps) {
            if (now === undefined) delete files[path]
            else files[path] = now
          }
          indexes.set(index, files)
          return {}
        }
        const bad = steps.find(({ path, was }) => it.files.get(`${dir}/${path}`) !== was)
        if (bad) return { exitCode: 1, stderr: `error: ${bad.path}: patch does not apply` }
        for (const { path, now } of steps) {
          if (now === undefined) it.files.delete(`${dir}/${path}`)
          else it.files.set(`${dir}/${path}`, now)
        }
        return {}
      }
      case 'merge-tree': {
        const [save, work] = [rest.at(-2)!, rest.at(-1)!]
        const base = filesOf(commitOf(work).parent ?? work)
        const [theirs, ours] = [filesOf(save), filesOf(work)]
        const merged: Files = {}
        const conflicts: string[] = []
        for (const path of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
          const [was, one, other] = [base[path], theirs[path], ours[path]]
          const isTorn = one !== other && one !== was && other !== was
          if (isTorn) conflicts.push(path)
          const text = isTorn ? `<<<<<<< save\n${one ?? ''}=======\n${other ?? ''}>>>>>>> work\n` : one === was ? other : one
          if (text !== undefined) merged[path] = text
        }
        const sorted = Object.fromEntries(Object.entries(merged).sort(([one], [other]) => (one < other ? -1 : 1)))
        return { exitCode: conflicts.length ? 1 : 0, stdout: [treeId(sorted), ...conflicts].map(word => `${word}\0`).join('') }
      }
      case 'read-tree':
        if (index) indexes.set(index, { ...filesOf(rest[0]!) })
        return {}
      case 'checkout':
        fill(dir, filesOf(rest.at(-1)!))
        return {}
      case 'worktree': {
        if (rest[0] === 'list') return { stdout: [ROOT, ...it.git.worktrees.keys()].map(path => `worktree ${path}\0HEAD x\0\0`).join('') }
        if (rest[0] === 'add') {
          const [path, commit] = [rest.at(-2)!, rest.at(-1)!]
          it.git.worktrees.set(path, commit)
          fill(path, filesOf(commit))
        }
        if (rest[0] === 'remove') {
          it.git.worktrees.delete(rest.at(-1)!)
          for (const path of [...it.files.keys()]) if (path.startsWith(`${rest.at(-1)!}/`)) it.files.delete(path)
        }
        return {}
      }
      case 'ls-tree':
        return { stdout: Object.keys(filesOf(rest[rest.indexOf('--') - 1]!)).filter(path => rest.includes(path)).map(path => `${path}\0`).join('') }
      case 'grep': {
        const commit = rest[rest.indexOf('--') - 1]!
        return { stdout: Object.entries(filesOf(commit)).filter(([path, text]) => rest.includes(path) && /^(<<<<<<<|>>>>>>>) /m.test(text)).map(([path]) => `${commit}:${path}\0`).join('') }
      }
      case 'for-each-ref':
        return { stdout: [...it.git.refs.keys()].map(ref => `${ref}\n`).join('') }
      default:
        return {}
    }
  }

  on('process.run', (_, e) => {
    const argv = [...e.argv]
    const { cwd = ROOT, env = {}, stdin, sandbox = false } = (e.init ?? {}) as { cwd?: string; env?: Record<string, string>; stdin?: string; sandbox?: boolean }
    const whole = (answer: Answer | void) => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...answer } })
    if (argv[0] === 'git') return whole(argv[1] === '--version' ? { stdout: it.git.version } : git(argv.slice(1), cwd, env, stdin))
    if (argv[0] === 'rm') return whole(void it.files.delete(argv.at(-1)!))
    if (argv[0] === 'sh' && argv[2]?.includes('xargs')) return whole({ stdout: it.git.loose })
    if (argv[0] === 'sh' && argv.length > 3) return whole()
    it.ran.push({ argv, cwd, env, sandbox })
    return whole(argv[0] === 'sh' ? it.commands[argv[2]!]?.({ cwd, env }) : undefined)
  })
  return it
}
