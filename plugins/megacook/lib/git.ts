/**
 * Everything megacook does with git. The person's own index, branch and commits
 * are never touched: a save point is a commit made through an index of our own
 * and kept under `refs/megacook/`, each cook works in a worktree cut from one,
 * and what a cook made lands as a patch on the working files.
 *
 * It takes the command runner as an argument, so the tests run it on real
 * repositories.
 */

import type { Change, Mess, Repo, Snap } from '../types'

export type Ran = { exitCode: number; stdout: string; stderr: string }
export type RunInit = { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }
export type Run = (argv: string[], init?: RunInit) => Promise<Ran>

/** A folder to photograph, and the index of ours that holds the photograph. */
export type Place = { dir: string; index: string }

export class GitError extends Error {}

/** `git merge-tree --write-tree` came with this one. */
const OLDEST = [2, 38] as const
const MOST_LOOSE_FILES = 5000
const MOST_LOOSE_BYTES = 300 * 1024 * 1024
const MOST_MESS = 1000
const CHUNK = 200
const NOWHERE = '0'.repeat(40)

/** What never belongs in a save point, even in a project whose .gitignore forgot it. */
const LEAVE_OUT = [
  ':(exclude,top).claude/worktrees',
  ...['node_modules', '.venv', '__pycache__', '.next', '.turbo', '.pytest_cache'].map(name => `:(exclude,top,glob)**/${name}/**`),
]

const OURS = [
  'git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
  '-c', 'apply.whitespace=nowarn', '-c', 'apply.ignoreWhitespace=no',
]

/** Save points are ours, so they carry no name of the person's. */
const WHO = {
  GIT_AUTHOR_NAME: 'megacook', GIT_AUTHOR_EMAIL: 'megacook@localhost',
  GIT_COMMITTER_NAME: 'megacook', GIT_COMMITTER_EMAIL: 'megacook@localhost',
}

const DIFF = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all']

async function tryGit(run: Run, dir: string, args: string[], init: Omit<RunInit, 'cwd'> = {}): Promise<Ran> {
  return run([...OURS, ...args], { timeoutMs: 120_000, ...init, cwd: dir, env: { LC_ALL: 'C', ...init.env } })
}

async function git(run: Run, dir: string, args: string[], init: Omit<RunInit, 'cwd'> = {}): Promise<string> {
  const { exitCode, stdout, stderr } = await tryGit(run, dir, args, init)
  if (exitCode !== 0) throw new GitError(`git ${args.find(word => !word.startsWith('-')) ?? ''} failed: ${lastLines(stderr || stdout, 4) || `exit ${exitCode}`}`)
  return stdout
}

function lastLines(text: string, count: number): string {
  return text.trim().split('\n').slice(-count).join('\n')
}

const words = (text: string) => text.split('\0').filter(Boolean)

// -------------------------------------------------------------------- finding out

export function readVersion(text: string): [number, number] | undefined {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(text) ?? []
  return major === undefined || minor === undefined ? undefined : [Number(major), Number(minor)]
}

/** Why this git will not do, or nothing. */
export async function gitTrouble(run: Run): Promise<string | undefined> {
  const { exitCode, stdout } = await run(['git', '--version']).catch(() => ({ exitCode: 127, stdout: '', stderr: '' }))
  const version = exitCode === 0 ? readVersion(stdout) : undefined
  if (!version) return 'Megacook needs git, and there is none here.'
  const isOld = version[0] < OLDEST[0] || (version[0] === OLDEST[0] && version[1] < OLDEST[1])
  return isOld ? `Megacook needs git ${OLDEST.join('.')} or later. This is ${version.join('.')}.` : undefined
}

/** The repository a folder is in, or nothing when it is in none. */
export async function findRepo(run: Run, cwd: string): Promise<Repo | undefined> {
  const { exitCode, stdout, stderr } = await tryGit(run, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel', '--show-prefix'])
  if (exitCode !== 0) {
    // Any other complaint is about a repository that is there, and must not get a second one made on top.
    if (/not a git repository/.test(stderr)) return undefined
    throw new GitError(`Git can not work in this folder: ${lastLines(stderr, 4)}`)
  }
  const [common = '', root = '', prefix = ''] = stdout.split('\n')
  return root ? { root, prefix: prefix.replace(/\/$/, ''), common } : undefined
}

export async function makeRepo(run: Run, cwd: string): Promise<Repo> {
  await git(run, cwd, ['init', '-q'])
  const repo = await findRepo(run, cwd)
  if (!repo) throw new GitError('git init ran, and git still finds no repository here.')
  return repo
}

/** Why a save point of this folder would be a bad idea, or nothing. */
export async function saveTrouble(run: Run, { root, prefix }: Repo): Promise<string | undefined> {
  if (prefix && (await tryGit(run, root, ['check-ignore', '-q', '--', prefix])).exitCode === 0) {
    return `Git ignores this folder (${prefix}), so nothing made here could be brought back. Open Claude Code somewhere git looks after.`
  }
  // Files git does not know yet go into the save point too, so their number and weight matter.
  const listing = [...OURS, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...LEAVE_OUT]
  const script = '"$@" | xargs -0 ls -lnd 2>/dev/null | awk \'{ n++; s += $5 } END { printf "%d %.0f", n, s }\''
  const { stdout } = await run(['sh', '-c', script, 'sh', ...listing], { cwd: root, timeoutMs: 120_000 })
  const [count = 0, bytes = 0] = stdout.trim().split(' ').map(Number)
  if (count <= MOST_LOOSE_FILES && bytes <= MOST_LOOSE_BYTES) return undefined
  return `Git does not know ${count.toLocaleString('en-US')} files here (${Math.round(bytes / 1024 / 1024)} MB) and nothing tells it to ignore them, so a save point would copy them all. Add what does not belong to .gitignore first.`
}

// -------------------------------------------------------------------- save points

/** The index of ours for a folder of this repository. */
export async function placeOf(run: Run, dir: string, orderId: string): Promise<Place> {
  const real = (await git(run, dir, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim()
  return { dir, index: `${real.slice(0, real.lastIndexOf('/'))}/megacook-${orderId}.index` }
}

/** Fills our index with the folder as it is now. */
async function photograph(run: Run, { dir, index }: Place): Promise<void> {
  const real = (await git(run, dir, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim()
  // Starting from the folder's own index keeps what git tracks although it is ignored, and is quick.
  // Its time goes with it: that is how git sees that a file may have changed in the very second it was read.
  const { exitCode, stderr } = await run(['sh', '-c', 'if [ -f "$1" ]; then cp -p "$1" "$2"; else rm -f "$2"; fi', 'sh', real, index])
  if (exitCode !== 0) throw new GitError(`Could not start a save point: ${lastLines(stderr, 2)}`)
  await git(run, dir, ['add', '-A', '--', ':/', ...LEAVE_OUT], { env: { GIT_INDEX_FILE: index }, timeoutMs: 300_000 })
}

/** The tree of a folder as it is now, the messes included. */
export async function treeOf(run: Run, place: Place): Promise<string> {
  await photograph(run, place)
  return (await git(run, place.dir, ['write-tree'], { env: { GIT_INDEX_FILE: place.index } })).trim()
}

/** Saves a folder as a commit under one of our refs. The same files as the parent make no new commit. */
export async function snap(run: Run, place: Place, { ref, message, parent, mess = {} }: { ref: string; message: string; parent?: Snap; mess?: Mess }): Promise<Snap> {
  const { dir, index } = place
  await photograph(run, place)
  await putBack(run, place, mess)
  const tree = (await git(run, dir, ['write-tree'], { env: { GIT_INDEX_FILE: index } })).trim()
  if (parent?.tree === tree) {
    await git(run, dir, ['update-ref', ref, parent.commit])
    return parent
  }
  return keep(run, dir, { tree, ref, message, parent })
}

async function keep(run: Run, dir: string, { tree, ref, message, parent }: { tree: string; ref: string; message: string; parent?: Snap | undefined }): Promise<Snap> {
  const commit = (await git(run, dir, ['commit-tree', tree, ...(parent ? ['-p', parent.commit] : []), '-m', message], { env: WHO })).trim()
  await git(run, dir, ['update-ref', ref, commit])
  return { commit, tree }
}

/** A save point by its commit alone. */
export async function snapAt(run: Run, { root }: Repo, commit: string): Promise<Snap> {
  return { commit, tree: (await git(run, root, ['rev-parse', '--verify', `${commit}^{tree}`])).trim() }
}

// ------------------------------------------------------ what the commands left

/** The entries that differ between two trees, as `mode id`, or `null` for no file. */
async function differences(run: Run, dir: string, from: string, to: string): Promise<{ path: string; was: string | null; now: string | null }[]> {
  if (from === to) return []
  const fields = words(await git(run, dir, ['diff-tree', '-r', '-z', '--raw', '--full-index', '--no-renames', from, to]))
  const list = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [oldMode = '', newMode = '', oldId = '', newId = ''] = fields[at]!.slice(1).split(' ')
    const entry = (mode: string, id: string) => (mode === '000000' ? null : `${mode} ${id}`)
    list.push({ path: fields[at + 1]!, was: entry(oldMode, oldId), now: entry(newMode, newId) })
  }
  return list
}

/**
 * Adds what a command left to the mess of a copy. Files made by installing,
 * showing or testing are not the cook's work, so they do not land.
 */
export async function addMess(run: Run, dir: string, mess: Mess, before: string, after: string): Promise<Mess> {
  const next = { ...mess }
  for (const { path, was, now } of await differences(run, dir, before, after)) {
    const first = next[path]?.now === was && next[path] ? next[path].was : was
    if (first === now) delete next[path]
    else next[path] = { was: first, now }
  }
  if (Object.keys(next).length > MOST_MESS) {
    throw new GitError(`The commands of this order left more than ${MOST_MESS} files that git does not ignore. Add them to .gitignore, or they would land with the work.`)
  }
  return next
}

/** Takes files that are still just as a command left them back to what they were, in our index alone. */
async function putBack(run: Run, { dir, index }: Place, mess: Mess): Promise<void> {
  const paths = Object.keys(mess)
  if (!paths.length) return
  const held = new Map<string, string>()
  for (let at = 0; at < paths.length; at += CHUNK) {
    const listed = await git(run, dir, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--full-name', '--', ...paths.slice(at, at + CHUNK)], { env: { GIT_INDEX_FILE: index } })
    for (const line of words(listed)) {
      const [, mode = '', id = '', path = ''] = /^(\d+) (\w+) \d\t([\s\S]*)$/.exec(line) ?? []
      held.set(path, `${mode} ${id}`)
    }
  }
  const lines = paths
    .filter(path => (held.get(path) ?? null) === mess[path]!.now)
    .map(path => `${mess[path]!.was ?? `0 ${NOWHERE}`}\t${path}\0`)
  if (lines.length) await git(run, dir, ['update-index', '-z', '--index-info'], { env: { GIT_INDEX_FILE: index }, stdin: lines.join('') })
}

// ------------------------------------------------------------------ the copies

/** Cuts a cook's own copy of the project out of a save point. */
export async function makeCopy(run: Run, { root, prefix }: Repo, path: string, commit: string): Promise<void> {
  await git(run, root, ['worktree', 'add', '-q', '--detach', path, commit], { timeoutMs: 300_000 })
  // A folder with nothing in it that git knows is not in the copy.
  if (prefix) await run(['mkdir', '-p', '--', `${path}/${prefix}`])
}

export async function changes(run: Run, dir: string, from: string, to: string): Promise<Change[]> {
  if (from === to) return []
  return words(await git(run, dir, ['diff', '--numstat', '-z', ...DIFF, from, to])).map(line => {
    const [added = '', removed = '', path = ''] = splitTabs(line)
    return { path, added: Number(added) || 0, removed: Number(removed) || 0, isBinary: added === '-' }
  })
}

function splitTabs(line: string): [string, string, string] {
  const first = line.indexOf('\t')
  const second = line.indexOf('\t', first + 1)
  return [line.slice(0, first), line.slice(first + 1, second), line.slice(second + 1)]
}

/**
 * Brings a copy up to the newest save point, its own work on top. Where the two
 * disagree, the copy gets git's conflict markers for its cook to settle.
 * `work` is the copy as it is, saved a moment ago with `base` as its parent.
 */
export async function catchUp(run: Run, copy: string, { work, save, ref }: { work: Snap; save: Snap; ref: string }): Promise<{ merged: Snap; conflicts: string[] }> {
  const { exitCode, stdout, stderr } = await tryGit(run, copy, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', save.commit, work.commit])
  const [tree, ...conflicts] = words(stdout)
  if (exitCode > 1 || !tree || !/^[0-9a-f]{40,64}$/.test(tree)) throw new GitError(`Could not bring the copy up to date: ${lastLines(stderr || stdout, 3)}`)
  const merged = tree === save.tree ? save : await keep(run, copy, { tree, ref, message: 'megacook: caught up', parent: save })
  await git(run, copy, ['update-ref', '--no-deref', 'HEAD', work.commit])
  await git(run, copy, ['read-tree', work.commit])
  // Files that did not change keep their times, so a running dev server sees only what did.
  await tryGit(run, copy, ['update-index', '-q', '--refresh'])
  await git(run, copy, ['checkout', '-q', '-f', '--detach', merged.commit], { timeoutMs: 300_000 })
  return { merged, conflicts }
}

/** What is left of a copy's mess after it caught up: files the save point knows are its own again. */
export async function messAfter(run: Run, dir: string, mess: Mess, merged: string): Promise<Mess> {
  const kept: Mess = {}
  const paths = Object.keys(mess)
  for (let at = 0; at < paths.length; at += CHUNK) {
    const some = paths.slice(at, at + CHUNK)
    const known = new Set(words(await git(run, dir, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--name-only', '--full-tree', merged, '--', ...some])))
    for (const path of some) if (!known.has(path)) kept[path] = { was: null, now: mess[path]!.now }
  }
  return kept
}

/** The files, out of these, that still have conflict markers in them. */
export async function unsettled(run: Run, dir: string, commit: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return []
  const { stdout } = await tryGit(run, dir, ['--literal-pathspecs', 'grep', '-l', '-z', '-I', '-E', '^(<<<<<<<|>>>>>>>) ', commit, '--', ...paths])
  return words(stdout).map(name => name.slice(commit.length + 1))
}

// --------------------------------------------------------------------- landing

/** Writes the patch between two save points. Says whether there is anything in it. */
async function patch(run: Run, root: string, from: string, to: string, file: string): Promise<boolean> {
  if (!(await changes(run, root, from, to)).length) return false
  await git(run, root, ['diff', '--binary', '--full-index', ...DIFF, '--src-prefix=a/', '--dst-prefix=b/', `--output=${file}`, from, to])
  return true
}

/**
 * Lays a change on the person's working files, whole or not at all: git checks
 * every file before it writes the first. Nothing is staged or committed.
 */
export async function land(run: Run, { root, common }: Repo, { from, to, isBack = false }: { from: string; to: string; isBack?: boolean }): Promise<boolean> {
  const file = `${common}/megacook-${to.slice(0, 12)}.patch`
  if (!(await patch(run, root, from, to, file))) return false
  try {
    const { exitCode, stderr } = await tryGit(run, root, ['apply', ...(isBack ? ['-R'] : []), file])
    if (exitCode !== 0) {
      const why = stderr.replace(/^error: /gm, '').trim().split('\n').slice(0, 4).join('\n')
      throw new GitError(`${isBack ? 'It can not be taken back cleanly' : 'It does not fit your folder as it is now'}, so nothing was changed.\n${why}`)
    }
    return true
  } finally {
    await run(['rm', '-f', '--', file])
  }
}

/**
 * The save point a cook builds on, without a change of its own that was taken
 * back. Else the next catching up would take that change out of its copy too.
 * It goes on the end of the save points, where the merges look for it.
 */
export async function without(run: Run, place: Place, { base, from, to, after, ref }: { base: Snap; from: string; to: string; after: Snap; ref: string }): Promise<Snap | undefined> {
  const { dir, index } = place
  const env = { GIT_INDEX_FILE: index }
  const file = `${index}.patch`
  await git(run, dir, ['read-tree', base.commit], { env })
  try {
    if (!(await patch(run, dir, from, to, file))) return undefined
    if ((await tryGit(run, dir, ['apply', '--cached', '-R', file], { env })).exitCode !== 0) return undefined
  } finally {
    await run(['rm', '-f', '--', file])
  }
  const tree = (await git(run, dir, ['write-tree'], { env })).trim()
  return keep(run, dir, { tree, ref, message: 'megacook: taken back', parent: after })
}

// ----------------------------------------------------------------- cleaning up

export type Leftover = { orderId: string; paths: string[]; refs: string[] }

const REFS = 'refs/megacook/'
const COPY = /\/\.claude\/worktrees\/megacook-([a-z0-9]+)-[a-z0-9]+$/

/** Every order that left copies or save points in this repository. */
export async function leftovers(run: Run, { root }: Repo): Promise<Leftover[]> {
  const found = new Map<string, Leftover>()
  const of = (orderId: string) => {
    const one = found.get(orderId) ?? { orderId, paths: [], refs: [] }
    found.set(orderId, one)
    return one
  }
  for (const line of words(await git(run, root, ['worktree', 'list', '--porcelain', '-z']))) {
    const path = line.startsWith('worktree ') ? line.slice(9) : ''
    const [, orderId] = COPY.exec(path) ?? []
    if (orderId) of(orderId).paths.push(path)
  }
  for (const ref of (await git(run, root, ['for-each-ref', '--format=%(refname)', REFS])).split('\n')) {
    const [orderId] = ref.slice(REFS.length).split('/')
    if (ref.startsWith(REFS) && orderId) of(orderId).refs.push(ref)
  }
  return [...found.values()]
}

/** Deletes an order's copies and save points. Whatever a cook made and nobody kept is gone after this. */
export async function sweep(run: Run, { root }: Repo, { orderId, paths, refs }: Leftover): Promise<void> {
  for (const path of paths) await git(run, root, ['worktree', 'remove', '--force', '--force', path], { timeoutMs: 300_000 })
  await git(run, root, ['worktree', 'prune'])
  if (refs.length) await git(run, root, ['update-ref', '--stdin'], { stdin: refs.map(ref => `delete ${ref}\n`).join('') })
  const own = (await placeOf(run, root, orderId)).index
  await run(['rm', '-f', '--', own])
}
